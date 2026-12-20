/**
 * 妙手 ERP · TikTok 美国订单区域标注 —— popup 脚本
 * 只做三件事：读写「自动标注」开关（chrome.storage.local）、向内容脚本要状态、触发一次手动扫描。
 * 不访问任何页面数据接口，不读写 Cookie / Token。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'mstAutoAnnotate'; // 与 content/rules.js 中 CONFIG.SCAN.storageKey 保持一致
  const REFRESH_INTERVAL = 1000;         // 弹窗打开期间的轻量刷新周期（毫秒）

  const $ = function (id) { return document.getElementById(id); };

  let activeTabId = null;
  let refreshing = false;

  // ===================== 基础封装 =====================

  function queryActiveTab() {
    return new Promise(function (resolve) {
      try {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          resolve((tabs && tabs[0]) || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function sendToTab(tabId, msg) {
    return new Promise(function (resolve) {
      if (tabId == null) { resolve(null); return; }
      try {
        chrome.tabs.sendMessage(tabId, msg, function (resp) {
          // 页面未注入内容脚本（非妙手页面 / 未刷新）时会有 lastError，需读取以消除控制台告警
          if (chrome.runtime.lastError) { resolve(null); return; }
          resolve(resp || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function readAuto() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get([STORAGE_KEY], function (res) {
          resolve(!!(res && res[STORAGE_KEY]));
        });
      } catch (e) {
        resolve(false);
      }
    });
  }

  function writeAuto(enabled) {
    return new Promise(function (resolve) {
      try {
        const data = {};
        data[STORAGE_KEY] = !!enabled;
        chrome.storage.local.set(data, function () { resolve(); });
      } catch (e) {
        resolve();
      }
    });
  }

  // ===================== 渲染 =====================

  function setNotice(text) {
    const el = $('notice');
    if (text) {
      el.textContent = text;
      el.hidden = false;
    } else {
      el.textContent = '';
      el.hidden = true;
    }
  }

  function renderAuto(enabled) {
    $('chkAuto').checked = !!enabled;
    const stateEl = $('autoState');
    stateEl.textContent = enabled ? '开' : '关';
    if (enabled) stateEl.classList.add('is-on');
    else stateEl.classList.remove('is-on');
  }

  function renderStats(stats) {
    const s = stats || { total: 0, east: 0, central: 0, west: 0, unconfirmed: 0 };
    $('statTotal').textContent = s.total || 0;
    $('statEast').textContent = s.east || 0;
    $('statCentral').textContent = s.central || 0;
    $('statWest').textContent = s.west || 0;
    $('statUnconfirmed').textContent = s.unconfirmed || 0;
  }

  function renderLogs(logs) {
    const list = $('logList');
    list.textContent = '';
    const items = logs || [];
    $('logCount').textContent = items.length ? '共 ' + items.length + ' 条' : '';

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'pop-empty';
      empty.textContent = '暂无记录，点击「立即扫描标注」开始';
      list.appendChild(empty);
      return;
    }

    items.forEach(function (log) {
      const item = document.createElement('div');
      item.className = 'pop-log-item';

      // 第一行：包裹号 + 结果徽标
      const top = document.createElement('div');
      top.className = 'pop-log-top';
      const no = document.createElement('span');
      no.className = 'pop-log-no';
      no.textContent = log.packageNo || '—';
      const badge = document.createElement('span');
      badge.className = 'pop-badge pop-badge--' + (log.region || 'unconfirmed');
      badge.textContent = log.regionLabel || '待确认';
      top.appendChild(no);
      top.appendChild(badge);

      // 第二行：时间 · 州 · 邮编 · 依据/原因
      const stateText = log.stateAbbr
        ? (log.stateRaw || '—') + ' (' + log.stateAbbr + ')'
        : (log.stateRaw || '—');
      const mid = document.createElement('div');
      mid.className = 'pop-log-mid';
      mid.textContent = (log.time ? log.time + ' · ' : '')
        + '州 ' + stateText
        + ' · 邮编 ' + (log.zip || '—')
        + ' · ' + (log.basisLabel || '无依据')
        + (log.reason ? '（' + log.reason + '）' : '');

      item.appendChild(top);
      item.appendChild(mid);
      list.appendChild(item);
    });
  }

  function applySnapshot(snap) {
    if (!snap || !snap.ok) {
      setNotice('未检测到订单页脚本：请打开妙手 ERP 订单处理页，并刷新页面后再试。');
      renderStats(null);
      renderLogs([]);
      return;
    }
    if (!snap.isTargetPage) {
      setNotice('当前页面不是妙手 ERP 订单处理页（/order/package/index），请切换到订单处理页后再试。');
    } else {
      setNotice('');
    }
    renderAuto(!!snap.autoEnabled);
    renderStats(snap.stats);
    renderLogs(snap.logs);
  }

  // ===================== 行为 =====================

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const snap = await sendToTab(activeTabId, { type: 'MST_GET_STATE' });
      applySnapshot(snap);
    } finally {
      refreshing = false;
    }
  }

  async function onScanClick() {
    const btn = $('btnScan');
    btn.disabled = true;
    btn.textContent = '扫描中…';
    try {
      const snap = await sendToTab(activeTabId, { type: 'MST_SCAN' });
      applySnapshot(snap);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即扫描标注';
    }
  }

  async function onAutoChange(e) {
    const enabled = !!e.target.checked;
    renderAuto(enabled);
    await writeAuto(enabled); // 写入 chrome.storage.local，内容脚本通过 storage.onChanged 同步
    // 内容脚本收到变化后会立即扫一次可见行，稍等其完成再刷新统计
    setTimeout(refresh, 450);
  }

  async function init() {
    const tab = await queryActiveTab();
    activeTabId = tab ? tab.id : null;

    // 默认关闭：storage 中无记录时为 false
    const auto = await readAuto();
    renderAuto(auto);

    $('btnScan').addEventListener('click', onScanClick);
    $('chkAuto').addEventListener('change', onAutoChange);

    await refresh();
    setInterval(refresh, REFRESH_INTERVAL);
  }

  init();
})();
