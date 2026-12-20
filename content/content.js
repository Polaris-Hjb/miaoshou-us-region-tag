/**
 * 妙手 ERP · TikTok 美国订单区域标注 —— 内容脚本
 *
 * 硬性边界（全程遵守）：
 *   - 只读页面 DOM；只插入 / 移除自己的 .mst-tag 标签，只在行上读写 data-mst-sig 属性
 *   - 不操作任何仓库下拉、不填表单、不点保存 / 提交、不派发任何点击/输入事件
 *   - 不读写 Cookie / Token / 页面 localStorage，不调用任何后台接口
 *
 * 说明：
 *   - 虚拟滚动导致未渲染的行不会被扫描；滚动到可见后由自动模式补标（或点 popup「立即扫描标注」）。
 *   - 页面改版后优先核对 SELECTORS.row（.package-virtual-table__row-wrapper）
 *     与 SELECTORS.platformItem（.platform-item）两个类名，配置都在 content/rules.js 顶部。
 */
(function () {
  'use strict';

  const RULES = typeof globalThis !== 'undefined' ? globalThis.MST_RULES : null;
  if (!RULES) return;

  const CONFIG = RULES.CONFIG;
  const classify = RULES.classify;
  const parseStateZip = RULES.parseStateZip;
  const extractPackageNo = RULES.extractPackageNo;
  const SELECTORS = CONFIG.SELECTORS;
  const TEXT = CONFIG.TEXT;
  const SCAN = CONFIG.SCAN;
  const TARGET_PAGE = CONFIG.TARGET_PAGE;
  const TAG_SELECTOR = '.' + SCAN.tagClass;

  // 扩展环境判断：真实扩展里有 chrome.runtime.id；本地 mock 页用兼容层或直接无 chrome 运行
  const HAS_CHROME = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
  const storage = HAS_CHROME && chrome.storage && chrome.storage.local ? chrome.storage.local : null;

  const state = {
    autoEnabled: false,   // 自动标注开关（来自 chrome.storage.local，默认关闭）
    observer: null,       // MutationObserver 实例
    debounceTimer: null,  // 自动模式节流窗口的补扫定时器
    lastAutoScanAt: 0,    // 上一次自动扫描时间戳
    records: new Map(),   // 行元素 → 标注记录（用于统计、日志；行被销毁后自动清理）
    logs: []              // 最近日志，新的在前（最多 SCAN.logLimit 条）
  };

  // ===================== 基础工具 =====================

  function formatTime(date) {
    const p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(date.getHours()) + ':' + p(date.getMinutes()) + ':' + p(date.getSeconds());
  }

  /** 当前是否为目标订单处理页（整页所有页签生效）且订单表格已渲染 */
  function isTargetPage() {
    const path = location.pathname || '';
    if (path.indexOf(TARGET_PAGE.pathPrefix) !== 0) return false;
    return !!document.querySelector(TARGET_PAGE.rootSelector);
  }

  /** 日志入栈（新的在前，超出上限截断） */
  function pushLog(rec) {
    state.logs.unshift({
      time: rec.time,
      packageNo: rec.packageNo,
      stateRaw: rec.stateRaw,
      stateAbbr: rec.stateAbbr,
      zip: rec.zip,
      region: rec.region,
      regionLabel: rec.regionLabel,
      basisLabel: rec.basisLabel,
      reason: rec.reason
    });
    if (state.logs.length > SCAN.logLimit) state.logs.length = SCAN.logLimit;
  }

  // ===================== 行标注 =====================

  /** 移除某一行上由插件插入的全部标签 */
  function removeTags(row) {
    const tags = row.querySelectorAll(TAG_SELECTOR);
    for (let i = 0; i < tags.length; i++) tags[i].remove();
  }

  /** 清除某一行上的标注与记录（行不再匹配过滤条件时调用） */
  function clearRowAnnotation(row) {
    removeTags(row);
    if (row.hasAttribute(SCAN.sigAttr)) row.removeAttribute(SCAN.sigAttr);
    state.records.delete(row);
  }

  /**
   * 在收件人列里按字段 label 找到「收件地区」与「省州/邮编」两个字段
   * 实际 DOM：.column-item-receiver > .jx-tooltip__trigger > .custom-field-wrapper ×N
   *           > .column-item-info > (.column-item-label + .column-item-value)
   */
  function findReceiverFields(receiver) {
    let countryRaw = null;
    let stateZipRaw = null;
    let stateZipWrapper = null;
    const wrappers = receiver.querySelectorAll(SELECTORS.fieldWrapper);
    for (let i = 0; i < wrappers.length; i++) {
      const w = wrappers[i];
      const labelEl = w.querySelector(SELECTORS.fieldLabel);
      const valueEl = w.querySelector(SELECTORS.fieldValue);
      const label = labelEl ? (labelEl.textContent || '').trim() : '';
      const value = valueEl ? (valueEl.textContent || '').trim() : '';
      if (label.indexOf(TEXT.countryLabel) !== -1) countryRaw = value;
      if (label.indexOf(TEXT.stateZipLabel) !== -1) {
        stateZipRaw = value;
        stateZipWrapper = w;
      }
    }
    return { countryRaw: countryRaw, stateZipRaw: stateZipRaw, stateZipWrapper: stateZipWrapper };
  }

  /**
   * 处理单行：过滤 → 解析 → 判定 → 去重 → 插入 / 更新 / 清除标签
   * 只读写自己的标签与 data-mst-sig 属性，不触碰页面任何其它节点或事件。
   */
  function processRow(row) {
    const receiver = row.querySelector(SELECTORS.receiverColumn);
    if (!receiver) {
      clearRowAnnotation(row);
      return;
    }

    // 1) 平台过滤：以 .platform-item 为准（避免商品标题里的 TikTok 字样干扰）；
    //    只有整行完全没有 .platform-item 元素时才回退到行文本（大小写不敏感）
    const platformItems = row.querySelectorAll(SELECTORS.platformItem);
    const keyword = TEXT.platformKeyword;
    let isTiktok = false;
    if (platformItems.length > 0) {
      for (let i = 0; i < platformItems.length; i++) {
        if ((platformItems[i].textContent || '').toLowerCase().indexOf(keyword) !== -1) {
          isTiktok = true;
          break;
        }
      }
    } else {
      isTiktok = (row.textContent || '').toLowerCase().indexOf(keyword) !== -1;
    }
    if (!isTiktok) {
      clearRowAnnotation(row);
      return;
    }

    // 2) 国家过滤：只认收件人列「收件地区」字段的值；
    //    平台标签 [TikTok本土-美国] 自带“美国”，不能拿整行文本判断
    const fields = findReceiverFields(receiver);
    const isUS = fields.countryRaw !== null
      ? fields.countryRaw.indexOf(TEXT.countryValue) !== -1
      : (receiver.textContent || '').indexOf(TEXT.countryValue) !== -1;
    if (!isUS) {
      clearRowAnnotation(row);
      return;
    }

    // 3) 解析州/邮编并判定（缺字段也会走 classify → 待确认）
    const parsed = parseStateZip(fields.stateZipRaw || '');
    const result = classify(parsed.stateRaw, parsed.zipRaw);
    const packageNo = extractPackageNo(row.textContent || '');

    // 行签名：包裹号 + 州原文 + 邮编原文 + 结果 + 依据。
    // 虚拟表格复用行节点时，签名变化会移除旧标签重新标注；签名一致则跳过，不重复插标签。
    const sig = JSON.stringify([packageNo || '', parsed.stateRaw || '', parsed.zipRaw || '', result.region, result.basis]);
    const existingTag = row.querySelector(TAG_SELECTOR);
    const prevRec = state.records.get(row);
    if (existingTag && row.getAttribute(SCAN.sigAttr) === sig && prevRec && prevRec.sig === sig) {
      return; // 已标注且内容未变：去重
    }

    removeTags(row);

    // 4) 插入标签：追加到「省州/邮编」的 .custom-field-wrapper 末尾（位于 .column-item-info 下方一行，
    //    不遮挡原文、不挤占原字段宽度）；若整列缺少该字段则退回插入收件人列末尾
    const anchor = fields.stateZipWrapper || receiver;
    const tag = document.createElement('span');
    tag.className = SCAN.tagClass + ' ' + result.className;
    tag.textContent = result.label;
    tag.title = result.title;
    tag.setAttribute('data-mst-region', result.region);
    tag.setAttribute('data-mst-basis', result.basis);
    anchor.appendChild(tag);

    row.setAttribute(SCAN.sigAttr, sig);

    // 5) 记录与日志（仅首次标注或内容变化时记一条）
    const rec = {
      sig: sig,
      packageNo: packageNo || '—',
      stateRaw: result.stateRaw || '—',
      stateAbbr: result.stateAbbr,
      zip: result.zip,
      region: result.region,
      regionLabel: result.label,
      basisLabel: result.basisLabel,
      reason: result.reason,
      time: formatTime(new Date())
    };
    state.records.set(row, rec);
    pushLog(rec);
  }

  // ===================== 扫描 =====================

  /** 行是否在（带缓冲的）视口内；虚拟滚动下用于自动模式只处理可见行 */
  function isRowVisible(row) {
    if (!row.isConnected || row.getClientRects().length === 0) return false;
    const rect = row.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const margin = SCAN.visibleMarginPx;
    return rect.bottom >= -margin && rect.top <= vh + margin;
  }

  /** 统计当前页面仍存活的行记录；顺带清理已从 DOM 移除的行 */
  function computeStats() {
    const stats = { total: 0, east: 0, central: 0, west: 0, unconfirmed: 0 };
    state.records.forEach(function (rec, row) {
      if (!row.isConnected) {
        state.records.delete(row);
        return;
      }
      stats.total += 1;
      if (Object.prototype.hasOwnProperty.call(stats, rec.region)) stats[rec.region] += 1;
    });
    return stats;
  }

  /**
   * 扫描行
   * @param {boolean} visibleOnly true = 只处理可见行（自动模式）；false = 处理当前已渲染的全部行（手动按钮）
   */
  function scan(visibleOnly) {
    if (!isTargetPage()) return;
    const rows = document.querySelectorAll(SELECTORS.row);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (visibleOnly && !isRowVisible(row)) continue;
      try {
        processRow(row);
      } catch (e) {
        // 单行解析异常不影响其它行
      }
    }
    computeStats();
  }

  // ===================== 自动模式：MutationObserver + 节流 + 滚动补标 =====================

  /** 判断一条 mutation 是否只是插件自己插入/移除 .mst-tag 造成的（避免自触发循环） */
  function isOwnMutation(m) {
    const target = m.target;
    if (target && target.nodeType === 1 && target.closest && target.closest(TAG_SELECTOR)) return true;
    const nodes = [];
    if (m.addedNodes) for (let i = 0; i < m.addedNodes.length; i++) nodes.push(m.addedNodes[i]);
    if (m.removedNodes) for (let i = 0; i < m.removedNodes.length; i++) nodes.push(m.removedNodes[i]);
    if (nodes.length === 0) return false;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.nodeType === 1 && n.classList && n.classList.contains(SCAN.tagClass)) continue;
      return false;
    }
    return true;
  }

  /**
   * 节流调度：同一个 300ms 窗口内最多扫描一次；窗口内后续变化合并到窗口结束时的补扫，
   * 保证翻页 / 筛选 / 虚拟滚动后的最终 DOM 状态都能被扫到。
   */
  function scheduleScan() {
    if (!state.autoEnabled) return;
    const now = Date.now();
    const elapsed = now - state.lastAutoScanAt;
    if (elapsed >= SCAN.debounceMs) {
      state.lastAutoScanAt = now;
      scan(true);
      return;
    }
    if (state.debounceTimer) return; // 已有窗口末补扫，等待它执行即可
    state.debounceTimer = setTimeout(function () {
      state.debounceTimer = null;
      state.lastAutoScanAt = Date.now();
      scan(true);
    }, SCAN.debounceMs - elapsed);
  }

  function onMutations(mutations) {
    for (let i = 0; i < mutations.length; i++) {
      if (!isOwnMutation(mutations[i])) {
        scheduleScan();
        return;
      }
    }
  }

  // 页面滚动不一定触发 DOM 变化（本页 20 行一次性渲染），用捕获阶段的 scroll 事件补标进入视口的行
  function onScroll() {
    if (!state.autoEnabled) return;
    if (!isTargetPage()) return;
    scheduleScan();
  }

  function startAuto() {
    if (state.observer) return;
    if (!document.body) return;
    state.observer = new MutationObserver(onMutations);
    state.observer.observe(document.body, { childList: true, subtree: true }); // 监听 body 子树变化
    document.addEventListener('scroll', onScroll, true); // 捕获阶段监听滚动容器
  }

  function stopAuto() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    document.removeEventListener('scroll', onScroll, true);
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }
  }

  /** 应用自动开关状态：开启时挂 observer 并立即扫一次可见行；关闭时仅停止监听，保留已有标签 */
  function applyAutoState(enabled) {
    const next = !!enabled;
    if (state.autoEnabled === next) {
      if (next && !state.observer) startAuto();
      return;
    }
    state.autoEnabled = next;
    if (next) {
      startAuto();
      state.lastAutoScanAt = 0;
      scan(true);
    } else {
      stopAuto();
    }
  }

  // ===================== popup 快照 =====================

  function buildSnapshot() {
    return {
      ok: true,
      isTargetPage: isTargetPage(),
      autoEnabled: state.autoEnabled,
      stats: computeStats(),
      logs: state.logs.slice(0, SCAN.logLimit)
    };
  }

  // ===================== 消息与存储 =====================

  function init() {
    // 1) 读取并监听自动标注开关（chrome.storage.local，默认关闭）
    if (storage) {
      try {
        storage.get([SCAN.storageKey], function (res) {
          applyAutoState(!!(res && res[SCAN.storageKey]));
        });
        if (HAS_CHROME && chrome.storage.onChanged && chrome.storage.onChanged.addListener) {
          chrome.storage.onChanged.addListener(function (changes, area) {
            if (area !== 'local' || !changes[SCAN.storageKey]) return;
            applyAutoState(!!changes[SCAN.storageKey].newValue);
          });
        }
      } catch (e) {
        // 扩展上下文失效（如扩展被重新加载）时忽略，等待页面刷新后重新注入
      }
    }

    // 2) popup 消息：获取状态 / 立即扫描
    if (HAS_CHROME && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
      chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'MST_GET_STATE') {
          sendResponse(buildSnapshot());
          return;
        }
        if (msg.type === 'MST_SCAN') {
          try {
            scan(false); // 手动按钮：扫描当前已渲染的全部行（不只可见行）
          } catch (e) {
            // 忽略单次扫描异常
          }
          sendResponse(buildSnapshot());
          return;
        }
      });
    }
  }

  // 暴露给本地 mock 页做自动化验证用（真实扩展里位于隔离世界，页面脚本访问不到，无副作用）
  globalThis.MST_CONTENT_API = {
    scanAll: function () { scan(false); return buildSnapshot(); },
    scanVisible: function () { scan(true); return buildSnapshot(); },
    getSnapshot: buildSnapshot
  };

  init();
})();
