/**
 * 妙手 ERP · TikTok 美国订单区域标注 —— 规则与配置模块（纯逻辑，无 DOM 依赖）
 *
 * ★★★ 配置区：页面改版或分仓规则调整时，优先只改本文件顶部配置 ★★★
 * 页面改版排查顺序：
 *   1) 先核对 CONFIG.SELECTORS.row（.package-virtual-table__row-wrapper）
 *   2) 再核对 CONFIG.SELECTORS.platformItem（.platform-item）
 *   3) 再核对收件人列相关选择器与 CONFIG.TEXT 关键字
 * 若虚拟滚动导致部分行未渲染，本插件只扫描当前已渲染 / 可见的行，滚动到该行后会自动补标。
 */
(function (root) {
  'use strict';

  // =====================================================================
  // 一、页面识别与选择器配置（页面改版后优先改这里）
  // =====================================================================
  const CONFIG = {
    TARGET_PAGE: {
      pathPrefix: '/order/package/index',      // 目标订单处理页路径前缀（整页所有页签生效：待处理/已处理等）
      rootSelector: '.package-virtual-table'   // 订单虚拟表格根节点，用于确认表格已渲染
    },
    SELECTORS: {
      row: '.package-virtual-table__row-wrapper', // 整行包裹（改版优先核对）
      platformItem: '.platform-item',             // 平台标签（改版优先核对），文本形如 [TikTok本土-美国]
      receiverColumn: '.column-item-receiver',    // 收件人列
      fieldWrapper: '.custom-field-wrapper',      // 收件人列内的每个字段块（收件地区 / 姓名 / 省州/邮编 / 买家留言）
      fieldLabel: '.column-item-label',           // 字段名，如「收件地区」「省州/邮编」
      fieldValue: '.column-item-value'            // 字段值，如「美国」「Pennsylvania / 16105」
    },
    TEXT: {
      platformKeyword: 'tiktok', // 平台关键词（大小写不敏感），只匹配 .platform-item 的文本
      countryLabel: '收件地区',   // 收件地区字段的 label 关键字
      countryValue: '美国',       // 收件地区字段的 value 关键字
      // 注意：只认收件人列里「收件地区」字段的值，不能拿整行文本判断，
      // 因为平台标签 [TikTok本土-美国] 本身自带“美国”二字，商品标题也可能含“美国 / TikTok”字样。
      stateZipLabel: '省州'       // 省州/邮编字段的 label 关键字（实际文本为「省州/邮编」）
    },
    PACKAGE_NO_PATTERN: /MS\d{10,}/,            // 包裹号提取正则（用于日志展示与行签名）
    ZIP_PATTERN: /^\s*(\d{5})(?:-\d{4})?\s*$/,  // 5 位邮编（兼容 ZIP+4，如 16105-1234，只取前 5 位）
    SCAN: {
      debounceMs: 300,              // 自动模式节流窗口（毫秒）：窗口内最多扫描一次
      visibleMarginPx: 200,         // 自动模式可见行判定的视口上下缓冲（像素）
      logLimit: 50,                 // popup「最近日志」最多保留条数
      storageKey: 'mstAutoAnnotate', // 自动标注开关在 chrome.storage.local 中的 key（默认关闭）
      tagClass: 'mst-tag',          // 标签基础 class（所有注入样式均以 mst- 开头）
      sigAttr: 'data-mst-sig'       // 行上去重签名属性（记录「包裹号|州|邮编|结果|依据」）
    }
  };

  // =====================================================================
  // 二、州全名 → 两字母缩写（含 DC；键统一为小写，查询前会先做标准化）
  // =====================================================================
  const STATE_NAME_TO_ABBR = {
    alabama: 'AL',
    alaska: 'AK',
    arizona: 'AZ',
    arkansas: 'AR',
    california: 'CA',
    colorado: 'CO',
    connecticut: 'CT',
    delaware: 'DE',
    'district of columbia': 'DC',
    florida: 'FL',
    georgia: 'GA',
    hawaii: 'HI',
    idaho: 'ID',
    illinois: 'IL',
    indiana: 'IN',
    iowa: 'IA',
    kansas: 'KS',
    kentucky: 'KY',
    louisiana: 'LA',
    maine: 'ME',
    maryland: 'MD',
    massachusetts: 'MA',
    michigan: 'MI',
    minnesota: 'MN',
    mississippi: 'MS',
    missouri: 'MO',
    montana: 'MT',
    nebraska: 'NE',
    nevada: 'NV',
    'new hampshire': 'NH',
    'new jersey': 'NJ',
    'new mexico': 'NM',
    'new york': 'NY',
    'north carolina': 'NC',
    'north dakota': 'ND',
    ohio: 'OH',
    oklahoma: 'OK',
    oregon: 'OR',
    pennsylvania: 'PA',
    'rhode island': 'RI',
    'south carolina': 'SC',
    'south dakota': 'SD',
    tennessee: 'TN',
    texas: 'TX',
    utah: 'UT',
    vermont: 'VT',
    virginia: 'VA',
    washington: 'WA',
    'west virginia': 'WV',
    wisconsin: 'WI',
    wyoming: 'WY'
  };

  // 特殊别名（标准化后匹配，避免 "Washington"（州）与 "Washington, D.C."（特区）混淆）
  // 标准化规则：转小写、去逗号/句点、压缩空白，因此 "Washington, D.C." → "washington dc"
  const STATE_ALIASES = {
    'district of columbia': 'DC',
    'washington dc': 'DC',
    'washington d c': 'DC',
    dc: 'DC'
  };

  // =====================================================================
  // 三、三仓州表（可增删改；同一州只能出现在一个仓）
  // 美东 = east，美中 = central，美西 = west
  // =====================================================================
  const STATE_REGION = {
    // 美东（蓝）
    east: [
      'ME', 'NH', 'VT', 'MA', 'RI', 'CT', 'NY', 'NJ', 'PA', 'DE', 'MD', 'DC',
      'VA', 'WV', 'NC', 'SC', 'GA', 'FL', 'AL', 'TN', 'MS'
    ],
    // 美中（绿）；LA（Louisiana）地理属美中南、邮编以 7 开头，归美中
    central: [
      'OH', 'KY', 'IN', 'MI', 'WI', 'IL', 'MO', 'IA', 'MN', 'ND', 'SD', 'NE',
      'KS', 'OK', 'TX', 'AR', 'LA'
    ],
    // 美西（橙）
    west: [
      'MT', 'WY', 'CO', 'NM', 'AZ', 'UT', 'ID', 'NV', 'CA', 'OR', 'WA', 'AK', 'HI'
    ]
  };

  // 由州表反推：缩写 → 仓（运行时自动生成，无需手工维护）
  const STATE_ABBR_TO_REGION = {};
  Object.keys(STATE_REGION).forEach(function (region) {
    STATE_REGION[region].forEach(function (abbr) {
      STATE_ABBR_TO_REGION[abbr] = region;
    });
  });

  // 全部美国州 + DC 的两字母缩写集合（用于识别「页面直接显示缩写」的写法）
  const US_STATE_ABBRS = {};
  Object.keys(STATE_NAME_TO_ABBR).forEach(function (name) {
    US_STATE_ABBRS[STATE_NAME_TO_ABBR[name]] = true;
  });

  // =====================================================================
  // 四、邮编兜底规则（仅当州识别不到 / 州不在三仓表内时使用）
  // 邮编首位 0/1/2/3 → 美东；4/5/6/7 → 美中；8/9 → 美西
  // =====================================================================
  const ZIP_FIRST_DIGIT_REGION = {
    '0': 'east',
    '1': 'east',
    '2': 'east',
    '3': 'east',
    '4': 'central',
    '5': 'central',
    '6': 'central',
    '7': 'central',
    '8': 'west',
    '9': 'west'
  };

  // =====================================================================
  // 五、结果展示配置（标签文字与 class 后缀；颜色在 annotate.css / popup.html）
  // =====================================================================
  const REGION_META = {
    east: { label: '美东', className: 'mst-tag--east' },
    central: { label: '美中', className: 'mst-tag--central' },
    west: { label: '美西', className: 'mst-tag--west' },
    unconfirmed: { label: '待确认', className: 'mst-tag--unconfirmed' }
  };
  const REGION_CN = { east: '美东', central: '美中', west: '美西', unconfirmed: '待确认' };

  // =====================================================================
  // 六、纯函数实现
  // =====================================================================

  /**
   * 标准化州名：
   *  - 忽略大小写、首尾空白、多余空格
   *  - 去掉逗号和句点（兼容 "Washington, D.C." / "St." 之类写法）
   *  - 先查特殊别名（DC），再查全名表，最后兼容页面直接显示两字母缩写的情况
   * @returns {{ abbr: string|null, key: string }} abbr 为两字母缩写；无法识别时为 null
   */
  function normalizeState(raw) {
    const text = String(raw == null ? '' : raw).replace(/[\u3000\s]+/g, ' ').trim();
    if (!text) return { abbr: null, key: '' };
    const key = text.toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
    if (Object.prototype.hasOwnProperty.call(STATE_ALIASES, key)) {
      return { abbr: STATE_ALIASES[key], key: key };
    }
    if (Object.prototype.hasOwnProperty.call(STATE_NAME_TO_ABBR, key)) {
      return { abbr: STATE_NAME_TO_ABBR[key], key: key };
    }
    if (/^[a-z]{2}$/.test(key) && US_STATE_ABBRS[key.toUpperCase()]) {
      return { abbr: key.toUpperCase(), key: key };
    }
    return { abbr: null, key: key };
  }

  /** 提取 5 位邮编（兼容 ZIP+4）；不合法返回 null */
  function extractZip(raw) {
    const m = String(raw == null ? '' : raw).match(CONFIG.ZIP_PATTERN);
    return m ? m[1] : null;
  }

  /** 州缩写 → 仓；不在三仓州表内返回 null */
  function getStateRegion(abbr) {
    return (abbr && STATE_ABBR_TO_REGION[abbr]) || null;
  }

  /** 5 位邮编 → 仓（按首位）；无效返回 null */
  function getZipRegion(zip) {
    if (!zip || !/^\d{5}$/.test(zip)) return null;
    return ZIP_FIRST_DIGIT_REGION[zip.charAt(0)] || null;
  }

  /**
   * 解析「省州/邮编」字段值，页面实际格式：Pennsylvania / 16105
   * 兼容：全角斜杠／多余空格／无斜杠但末尾是邮编（Pennsylvania 16105）
   * @returns {{ stateRaw: string, zipRaw: string }}
   */
  function parseStateZip(valueText) {
    const text = String(valueText == null ? '' : valueText).replace(/\s+/g, ' ').trim();
    if (!text) return { stateRaw: '', zipRaw: '' };
    const parts = text.split(/[\/／]/);
    if (parts.length >= 2) {
      return { stateRaw: parts[0].trim(), zipRaw: parts.slice(1).join(' ').trim() };
    }
    const m = text.match(/^(.*?)[\s,]+(\d{5}(?:-\d{4})?)$/);
    if (m) return { stateRaw: m[1].trim(), zipRaw: m[2].trim() };
    return { stateRaw: text, zipRaw: '' };
  }

  /** 从整行文本中提取包裹号（MS + 至少 10 位数字） */
  function extractPackageNo(text) {
    const m = String(text == null ? '' : text).match(CONFIG.PACKAGE_NO_PATTERN);
    return m ? m[0] : null;
  }

  /**
   * 分仓判定核心
   * 优先级：州优先，邮编兜底；两者冲突以州为准；无法识别一律「待确认」，不默认归仓
   * @param {string} stateRaw 页面上的州原文（全名或缩写）
   * @param {string} zipRaw   页面上的邮编原文（5 位或 ZIP+4）
   * @returns {object} 判定结果（含 region / label / basis / reason / title 等）
   */
  function classify(stateRaw, zipRaw) {
    const cleanState = String(stateRaw == null ? '' : stateRaw).replace(/\s+/g, ' ').trim();
    const cleanZipRaw = String(zipRaw == null ? '' : zipRaw).replace(/\s+/g, ' ').trim();
    const st = normalizeState(cleanState);
    const zip = extractZip(cleanZipRaw);
    const stateRegion = st.abbr ? getStateRegion(st.abbr) : null;
    const zipRegion = zip ? getZipRegion(zip) : null;

    let region;
    let basis;
    let reason;

    if (stateRegion) {
      // 1) 州命中三仓表：以州为准（即使邮编缺失或与州冲突）
      region = stateRegion;
      basis = 'state';
      if (zipRegion && zipRegion !== region) {
        reason = '州命中' + REGION_CN[region] + '；邮编段指向' + REGION_CN[zipRegion] + '，以州为准';
      } else {
        reason = '州命中三仓州表';
      }
    } else if (zipRegion) {
      // 2) 州识别不到 / 不在表内：邮编兜底
      region = zipRegion;
      basis = 'zip';
      if (!cleanState) {
        reason = '州字段缺失，按邮编兜底';
      } else if (st.abbr) {
        reason = '州不在三仓州表内，按邮编兜底';
      } else {
        reason = '州未识别，按邮编兜底';
      }
    } else {
      // 3) 无法识别：待确认
      region = 'unconfirmed';
      basis = 'none';
      if (!cleanState && !cleanZipRaw) {
        reason = '缺少州和邮编';
      } else if (!cleanState) {
        reason = '缺少州，且邮编无效';
      } else if (!st.abbr) {
        reason = cleanZipRaw ? '州未识别，且邮编无效' : '州未识别，且缺少邮编';
      } else {
        reason = cleanZipRaw ? '州不在三仓州表内，且邮编无效' : '州不在三仓州表内，且缺少邮编';
      }
    }

    // 生成 title 悬停提示：判定依据（按州/按邮编）、州、邮编、结果
    const stateText = cleanState
      ? cleanState + (st.abbr ? ' (' + st.abbr + ')' : '（未识别）')
      : '—';
    const zipText = zip
      ? zip + '（首位 ' + zip.charAt(0) + ' → ' + (zipRegion ? REGION_CN[zipRegion] : '未知') + '）'
      : (cleanZipRaw ? cleanZipRaw + '（格式无效）' : '—');

    let title;
    if (basis === 'state') {
      title = '判定依据：按州 | 州：' + stateText + ' | 邮编：' + zipText + ' | 结果：' + REGION_CN[region];
      if (zipRegion && zipRegion !== region) {
        title += ' | 备注：邮编段指向' + REGION_CN[zipRegion] + '，与州不一致，以州为准';
      }
    } else if (basis === 'zip') {
      title = '判定依据：按邮编（' + reason + '） | 州：' + stateText + ' | 邮编：' + zipText + ' | 结果：' + REGION_CN[region];
    } else {
      title = '判定依据：无 | 州：' + stateText + ' | 邮编：' + zipText + ' | 结果：待确认 | 原因：' + reason;
    }

    const meta = REGION_META[region];
    return {
      region: region,                                         // east | central | west | unconfirmed
      label: meta.label,                                      // 美东 | 美中 | 美西 | 待确认
      className: meta.className,                              // mst-tag--xxx
      basis: basis,                                           // state | zip | none
      basisLabel: basis === 'state' ? '按州' : (basis === 'zip' ? '按邮编' : '无依据'),
      stateRaw: cleanState,                                   // 州原文
      stateAbbr: st.abbr,                                     // 州缩写或 null
      zip: zip,                                               // 5 位邮编或 null
      zipRaw: cleanZipRaw,                                    // 邮编原文
      zipRegion: zipRegion,                                   // 邮编段指向的仓或 null
      conflict: !!(basis === 'state' && zipRegion && zipRegion !== region), // 州与邮编是否冲突
      reason: reason,                                         // 简短原因（用于日志与 title）
      title: title                                            // 标签 title 完整提示
    };
  }

  const api = {
    CONFIG: CONFIG,
    STATE_NAME_TO_ABBR: STATE_NAME_TO_ABBR,
    STATE_ALIASES: STATE_ALIASES,
    STATE_REGION: STATE_REGION,
    STATE_ABBR_TO_REGION: STATE_ABBR_TO_REGION,
    US_STATE_ABBRS: US_STATE_ABBRS,
    ZIP_FIRST_DIGIT_REGION: ZIP_FIRST_DIGIT_REGION,
    REGION_META: REGION_META,
    REGION_CN: REGION_CN,
    normalizeState: normalizeState,
    extractZip: extractZip,
    getStateRegion: getStateRegion,
    getZipRegion: getZipRegion,
    parseStateZip: parseStateZip,
    extractPackageNo: extractPackageNo,
    classify: classify
  };

  root.MST_RULES = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api; // 供 Node 单元测试使用
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
