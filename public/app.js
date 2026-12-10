(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const ui = {
    app: $('app'), form: $('search-form'), serial: $('serial-input'), brand: $('brand-select'), query: $('query-button'), message: $('search-message'),
    picker: $('model-picker'), pickerTitle: $('model-picker-title'), levelTabs: $('level-tabs'), modelSearch: $('model-search'), pickerMessage: $('picker-message'), modelOptions: $('model-options'), catalogBack: $('catalog-back'),
    lookupHelp: $('lookup-help'), lookupHelpGlobal: $('lookup-help-global'), warrantySummary: $('warranty-summary'), warrantyDetails: $('warranty-details'), warrantyCoverages: $('warranty-coverages'),
    result: $('result-view'), modelTitle: $('model-title'), modelSubtitle: $('model-subtitle'), parentPlatformLink: $('parent-platform-link'), matchLabel: $('match-label'), warranty: $('warranty-link'), warrantyGlobal: $('warranty-global-link'),
    configuration: $('device-configuration'), configurationLink: $('configuration-link'), slotNote: $('slot-note'),
    cpu: $('cpu-tim'), gpu: $('gpu-tim'), inverted: $('inverted-motherboard'), battery: $('battery-connector'), memory: $('memory-slots'), ssd: $('ssd-slots'),
    connectorGroup: $('connector-group'), connectorHelp: $('connector-help'), connectorPopover: $('connector-popover'), connectorMedia: $('connector-media'), connectorCaption: $('connector-caption'),
    tabs: $('diagram-tabs'), diagramContent: $('diagram-content'), figure: $('diagram-figure'), image: $('diagram-image'), caption: $('diagram-caption'), diagramEmpty: $('diagram-empty'), diagramEmptyText: $('diagram-empty-text'),
    resources: $('resources-list'), sourcesDetails: $('sources-details'), specDetails: $('spec-details'), sources: $('sources-list'),
    boardPanel: $('board-panel'), boardMeta: $('board-meta'), biosKeys: $('bios-keys'), boardDocs: $('board-docs'), diagDetails: $('diag-details'), diagSummary: $('diag-summary'), diagList: $('diag-list'),
    lightbox: $('lightbox'), lightboxImage: $('lightbox-image'), lightboxCaption: $('lightbox-caption'), lightboxClose: $('lightbox-close'),
    comments: $('comments-list'), commentForm: $('comment-form'), commentText: $('comment-text'), commentMessage: $('comment-message'), commentSubmit: $('comment-submit'), commentNickname: $('comment-nickname'), commentUndo: $('comment-undo')
  };
  const state = { brands: [], configLoaded: false, version: 0, brandId: '', level: 'all', showAllComments: false, model: null, device: null, warranty: null, imageKind: 'screws', matchMode: '', queryBusy: false, commentBusy: false, commentRequest: 0 };
  const commentsCache = new Map();
  const commentActions = new Set();
  const deletedComments = new Map();
  const commentEpochs = new Map();
  const controllers = { identify: null, models: null, model: null, comments: null, enrichment: null };
  const imageLabels = { screws: '螺丝位置', cables: '后盖排线', battery: '电池接口', thermal: '导热位置' };
  let configPromise = null;
  let searchTimer;
  let connectorTimer;
  let enrichmentPoll = null;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function safeUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try { const url = new URL(value, location.origin); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
  }
  function externalLink(url, text, className = '') {
    const href = safeUrl(url);
    if (!href) return null;
    const link = element('a', className, text);
    link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    return link;
  }
  function setLink(node, url) {
    const href = safeUrl(url);
    node.hidden = !href;
    if (href) node.href = href; else node.removeAttribute('href');
  }
  function officialUrl(brandId, fallback, kind = 'warranty') {
    const serial = normalizedSerial();
    if (brandId === 'lenovo' && /^[A-Z0-9]{6,20}$/.test(serial)) {
      if (kind === 'global_warranty') return `https://pcsupport.lenovo.com/us/en/warranty-lookup`;
      const page = kind === 'configuration' ? 'deviceDeploy' : 'deviceGuarantee';
      const url = new URL(`https://newsupport.lenovo.com.cn/${page}.html`);
      url.searchParams.set('fromsource', page); url.searchParams.set('selname', serial);
      return url.href;
    }
    if ((kind === 'warranty' || kind === 'global_warranty') && brandId === 'dell' && /^[A-Z0-9]{7}$/.test(serial)) {
      const locale = kind === 'global_warranty' ? 'en-us' : 'zh-cn';
      return `https://www.dell.com/support/home/${locale}/product-support/servicetag/${encodeURIComponent(serial)}/overview`;
    }
    const hp = state.device?.officialWarranty;
    if ((kind === 'warranty' || kind === 'global_warranty') && brandId === 'hp' && hp && /^[A-Z0-9]{10,15}$/.test(serial) &&
        /^\d{3,20}$/.test(hp.seriesId) && /^\d{3,20}$/.test(hp.modelId) &&
        /^[a-z0-9][a-z0-9.-]{0,199}$/.test(hp.slug) && !hp.slug.includes('..') && /^[A-Z0-9]{6,16}$/.test(hp.sku)) {
      const locale = kind === 'global_warranty' ? 'us-en' : 'cn-zh';
      const url = new URL(`https://support.hp.com/${locale}/warrantyresult/${hp.slug}/${hp.seriesId}/model/${hp.modelId}`);
      url.searchParams.set('sku', hp.sku); url.searchParams.set('serialnumber', serial);
      return url.href;
    }
    return fallback;
  }
  function showMessage(text, isError = false) {
    ui.message.textContent = text || '';
    ui.message.hidden = !text;
    ui.message.classList.toggle('is-error', isError);
  }
  function setBusy(value) {
    state.queryBusy = value; ui.query.disabled = value; ui.query.textContent = value ? '查询中…' : '查询';
  }
  function brandFor(id) { return state.brands.find(brand => brand.id === id); }
  function normalizedSerial() { return ui.serial.value.trim().toUpperCase(); }
  function candidateBrand() {
    const value = normalizedSerial();
    let candidate = '';
    if (/^(PF|MP|LR|R9|Y9)[A-Z0-9]{1,10}$/.test(value)) candidate = 'lenovo';
    else if (/^(CND|5CG|5CD|8CG)[A-Z0-9]{1,12}$/.test(value)) candidate = 'hp';
    else if (/^[MNPSTUVW][1-9ABC][A-Z0-9]{1,13}$/.test(value)) candidate = 'asus';
    else if (/^[A-Z0-9]{7}$/.test(value)) candidate = 'dell';
    return brandFor(candidate) ? candidate : '';
  }
  function updateAutoBrand() {
    const automatic = ui.brand.options[0];
    const candidate = brandFor(candidateBrand());
    automatic.textContent = !normalizedSerial() ? '品牌：自动' : candidate ? `自动（${candidate.name.split('/')[0].trim()}）` : '自动（未知）';
  }
  function closeConnector() { clearTimeout(connectorTimer); ui.connectorPopover.hidden = true; ui.connectorHelp.setAttribute('aria-expanded', 'false'); ui.connectorMedia.querySelector('video')?.pause(); }
  function stopEnrichmentPolling() {
    if (enrichmentPoll) { clearTimeout(enrichmentPoll.timer); clearTimeout(enrichmentPoll.deadlineTimer); }
    enrichmentPoll = null;
    controllers.enrichment?.abort(); controllers.enrichment = null;
    if (ui.message.textContent === '正在补充资料…') showMessage('');
  }
  function mergePolledModel(previous, incoming) {
    const model = {...previous,...incoming,id:previous.id};
    model.gpuType = explicitGpuType(previous.gpuType, incoming.gpuType);
    for (const key of ['cpuTim','gpuTim','memoryType','ssdType']) {
      if (key === 'gpuTim' && model.gpuType === 'discrete' && (isIntegratedGpuMaterial(previous[key]) || typeof previous[key] === 'string' && previous[key].trim() === '无')) continue;
      if (typeof previous[key] === 'string' && previous[key].trim()) model[key] = previous[key];
    }
    for (const key of ['memorySlotsTotal','ssdSlotsTotal']) {
      if (Number.isInteger(previous[key]) && previous[key] >= 0 && !(key === 'memorySlotsTotal' && previous.memorySlotsScope && !incoming.memorySlotsScope)) model[key] = previous[key];
    }
    if (typeof previous.invertedMotherboard === 'boolean') model.invertedMotherboard = previous.invertedMotherboard;
    if (previous.batteryConnector) model.batteryConnector = previous.batteryConnector;
    for (const key of ['resources','sources','images','boardDocuments']) {
      const seen = new Set();
      model[key] = [...(previous[key] || []),...(incoming[key] || [])].filter(item => {
        const identity = JSON.stringify(key === 'sources' ? [item?.url,item?.scope,item?.evidenceLevel] : [item?.kind,item?.url]);
        if (seen.has(identity)) return false;
        seen.add(identity); return true;
      });
    }
    if (!model.biosKeys && previous.biosKeys) model.biosKeys = previous.biosKeys;
    if (!model.boardNumber && previous.boardNumber) model.boardNumber = previous.boardNumber;
    if (!model.boardRevision && previous.boardRevision) model.boardRevision = previous.boardRevision;
    if ((!model.diagnosticCodes || !model.diagnosticCodes.length) && previous.diagnosticCodes?.length) model.diagnosticCodes = previous.diagnosticCodes;
    return model;
  }
  function startEnrichmentPolling(metadata, version) {
    stopEnrichmentPolling();
    if (!metadata?.pending || !/^[a-f0-9]{64}$/.test(metadata.key || '') || !state.model) return;
    const poll = {key:metadata.key,modelId:state.model.id,version,attempts:0,until:Date.now()+30000,timer:null};
    enrichmentPoll = poll; showMessage('正在补充资料…');
    function finish() {
      if (enrichmentPoll !== poll) return;
      stopEnrichmentPolling();
      if (ui.message.textContent === '正在补充资料…') showMessage('');
    }
    function current() { return enrichmentPoll === poll && version === state.version && state.model?.id === poll.modelId && !ui.result.hidden; }
    async function refresh() {
      if (!current()) return;
      if (++poll.attempts > 15 || Date.now() >= poll.until) { finish(); return; }
      const controller = new AbortController(); controllers.enrichment = controller;
      try {
        const data = await api(`/api/models/${encodeURIComponent(poll.modelId)}/enrichment?key=${poll.key}`,{},controller);
        if (!current() || controller.signal.aborted) return;
        if (data.enrichment?.key !== poll.key || !data.model?.id || data.model.brandId !== state.model.brandId) { finish(); return; }
        // Keep the selected alias stable for an open comment editor and comment
        // drafts while the background job may link it to a canonical platform.
        const previous = state.model;
        const updated = mergePolledModel(previous,data.model);
        if (JSON.stringify(updated) !== JSON.stringify(previous)) {
          state.model = updated;
          renderModel(updated,true,previous);
        }
        if (!data.enrichment.pending) { finish(); return; }
      } catch (error) {
        if (!current() || controller.signal.aborted && !error.isTimeout) return;
      }
      if (!current()) return;
      if (poll.attempts >= 15 || Date.now() >= poll.until) { finish(); return; }
      poll.timer = setTimeout(refresh,2000);
    }
    poll.deadlineTimer = setTimeout(finish,30000);
    poll.timer = setTimeout(refresh,2000);
  }
  function resetView() {
    stopEnrichmentPolling();
    state.version += 1;
    state.model = null; state.device = null; state.warranty = null; state.brandId = ''; state.matchMode = '';
    for (const key of Object.keys(controllers)) { controllers[key]?.abort(); controllers[key] = null; }
    clearTimeout(searchTimer); closeConnector();
    ui.result.hidden = true; ui.picker.hidden = true; ui.catalogBack.hidden = true; ui.lookupHelp.hidden = true; if (ui.lookupHelpGlobal) ui.lookupHelpGlobal.hidden = true; ui.app.classList.add('is-home');
    ui.modelSearch.value = ''; ui.modelSearch.disabled = false; ui.pickerMessage.textContent = ''; ui.modelOptions.replaceChildren();
    ui.brand.classList.remove('is-error'); ui.brand.removeAttribute('aria-invalid');
    ui.commentText.value = ''; ui.commentMessage.textContent = ''; ui.commentMessage.classList.remove('is-error'); ui.commentUndo.hidden = true;
    setBusy(false);
  }
  async function api(url, options = {}, controller) {
    const ownController = controller || new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ownController.abort(); }, 18000);
    try {
      const response = await fetch(url, { ...options, signal: ownController.signal, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers } });
      let data;
      try { data = await response.json(); } catch { throw new Error('查询服务返回异常，请稍后重试。'); }
      if (!response.ok) throw new Error(data.message || data.error || '暂时无法完成请求，请稍后重试。');
      return data;
    } catch (error) {
      if (timedOut) { const timeout = new Error('查询超时，请重试。'); timeout.isTimeout = true; throw timeout; }
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function loadConfig() {
    if (state.configLoaded) return;
    if (configPromise) return configPromise;
    configPromise = (async () => {
      const data = await api('/api/config');
      state.brands = Array.isArray(data.brands) ? data.brands.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string') : [];
      const previous = ui.brand.value;
      ui.brand.replaceChildren(element('option', '', '品牌：自动'));
      ui.brand.options[0].value = '';
      for (const brand of state.brands) { const option = element('option', '', brand.name); option.value = brand.id; ui.brand.append(option); }
      ui.brand.value = brandFor(previous) ? previous : '';
      state.configLoaded = true; updateAutoBrand();
    })();
    try { await configPromise; } finally { configPromise = null; }
  }
  function errorMessage(error) { return error.name === 'AbortError' ? '查询超时，请重试。' : error.message || '暂时无法连接查询服务。'; }
  async function identify(event) {
    event.preventDefault();
    if (state.queryBusy) return;
    const serial = normalizedSerial();
    resetView();
    const version = state.version;
    setBusy(true); showMessage('');
    try {
      await loadConfig();
      if (version !== state.version) return;
      const explicitBrand = ui.brand.value;
      if (!serial) {
        state.brandId = explicitBrand;
        ui.lookupHelp.hidden = true;
        if (ui.lookupHelpGlobal) ui.lookupHelpGlobal.hidden = true;
        await openModelPicker(version,true);
        return;
      }
      const candidate = candidateBrand();
      if (!explicitBrand && !candidate) { requestBrand(); return; }
      const controller = new AbortController(); controllers.identify = controller;
      const body = { serialNumber: serial };
      if (explicitBrand) body.brandId = explicitBrand;
      const data = await api('/api/identify', { method: 'POST', body: JSON.stringify(body) }, controller);
      if (version !== state.version) return;
      const brandId = data.brandId || explicitBrand || candidate;
      if (data.status === 'needs_brand') { requestBrand(data.message); return; }
      if (data.status === 'matched' && data.model?.id) {
        state.brandId = brandId; state.device = data.device || null; state.warranty = data.warranty || null;
        await selectModel(data.model.id, 'serial', version, data.model, data.enrichment); return;
      }
      if (['not_found', 'not_configured', 'provider_unavailable', 'needs_model'].includes(data.status)) {
        showMessage(data.message || '厂商查询暂时不可用，请稍后重试。', true);
        const cnUrl = officialUrl(brandId, data.warrantyUrl || brandFor(brandId)?.warrantyUrl);
        const glUrl = officialUrl(brandId, data.globalWarrantyUrl || brandFor(brandId)?.globalWarrantyUrl, 'global_warranty');
        setLink(ui.lookupHelp, cnUrl);
        if (ui.lookupHelpGlobal) setLink(ui.lookupHelpGlobal, glUrl && glUrl !== cnUrl ? glUrl : null);
        if (brandFor(brandId)) { state.brandId = brandId; setBusy(false); await openModelPicker(version, true); }
        return;
      }
      throw new Error(data.message || '暂时未能匹配设备，请核对序列号和品牌。');
    } catch (error) {
      if (version === state.version) {
        showMessage(errorMessage(error), true);
        const brandId = ui.brand.value || candidateBrand();
        if (brandFor(brandId)) {
          state.brandId = brandId;
          const cnUrl = officialUrl(brandId, brandFor(brandId)?.warrantyUrl);
          const glUrl = officialUrl(brandId, brandFor(brandId)?.globalWarrantyUrl, 'global_warranty');
          setLink(ui.lookupHelp, cnUrl);
          if (ui.lookupHelpGlobal) setLink(ui.lookupHelpGlobal, glUrl && glUrl !== cnUrl ? glUrl : null);
          setBusy(false); await openModelPicker(version, true);
        }
      }
    }
    finally { if (version === state.version) setBusy(false); }
  }
  function requestBrand(message) {
    showMessage(message || '品牌未知，请选择品牌。', true);
    ui.brand.classList.add('is-error'); ui.brand.setAttribute('aria-invalid', 'true'); ui.brand.focus();
  }
  async function openModelPicker(version, resetSearch = false) {
    if (version !== state.version || state.brandId && !brandFor(state.brandId)) return;
    stopEnrichmentPolling();
    state.model = null; state.device = null; state.warranty = null; state.matchMode = '';
    closeConnector();
    ui.result.hidden = true; ui.catalogBack.hidden = true; ui.picker.hidden = false;
    ui.pickerTitle.textContent = state.brandId ? `${brandFor(state.brandId).name}型号资料` : '全部型号资料';
    ui.modelSearch.disabled = false; ui.app.classList.remove('is-home');
    if (resetSearch) ui.modelSearch.value = '';
    await searchModels(ui.modelSearch.value.trim(), version);
  }
  async function searchModels(query, version = state.version) {
    if (version !== state.version || ui.picker.hidden) return;
    controllers.models?.abort();
    const controller = new AbortController(); controllers.models = controller;
    const brandId = state.brandId;
    ui.pickerMessage.hidden = false; ui.pickerMessage.textContent = '正在读取型号资料…'; ui.modelOptions.replaceChildren();
    try {
      // 目录十万级：按 50 条分页拉取，滚动到“加载更多”再取下一页，避免一次渲染十万个按钮。
      const pageSize = 50;
      const fetchPage = async (offset, wantStats = false) => {
        const params = new URLSearchParams({ q: query, limit: String(pageSize), offset: String(offset), level: state.level });
        if (brandId) params.set('brandId', brandId);
        if (wantStats) params.set('stats', '1');
        const data = await api(`/api/models?${params}`, {}, controller);
        const list = Array.isArray(data.models) ? data.models.filter(model => model?.id && (!brandId || model.brandId === brandId)) : [];
        return { list, total: Number.isFinite(data.total) ? data.total : offset + list.length, stats: data.stats || null };
      };
      const appendModels = (list, fragment) => {
        for (const model of list) {
          const button = element('button', 'model-option'); button.type = 'button';
          const labels = element('span'); labels.append(element('span', 'model-option-title', model.displayName || model.modelCode || '未命名型号'));
          if (model.recordType === 'sku') labels.append(element('span', 'model-option-tag', 'SKU'));
          const alias = model.matchedIdentity;
          const detail = [!brandId ? brandFor(model.brandId)?.name : '', alias?.displayName && alias.displayName !== model.displayName ? alias.displayName : '', alias?.modelCode || model.modelCode, model.year].filter(Boolean).join(' · ');
          if (detail) labels.append(element('span', 'model-option-meta', detail));
          button.append(labels, element('span', 'model-option-arrow', '›'));
          button.addEventListener('click', () => {
            if (state.queryBusy || ui.picker.hidden || brandId !== state.brandId || version !== state.version) return;
            const nextVersion = ++state.version;
            stopEnrichmentPolling();
            clearTimeout(searchTimer);
            for (const key of ['models', 'model', 'comments']) { controllers[key]?.abort(); controllers[key] = null; }
            state.device = null; state.warranty = null;
            selectModel(model.id, 'catalog', nextVersion);
          });
          fragment.append(button);
        }
      };
      const first = await fetchPage(0, true);
      if (version !== state.version || controller !== controllers.models || controller.signal.aborted || brandId !== state.brandId || ui.picker.hidden) return;
      if (first.stats && ui.levelTabs) {
        const bucket = brandId ? first.stats.byBrand?.[brandId] : first.stats;
        const pCount = bucket?.platform ?? 0, sCount = bucket?.sku ?? 0;
        ui.levelTabs.querySelectorAll('[data-level]').forEach(tab => {
          const lv = tab.dataset.level;
          tab.setAttribute('aria-selected', String(lv === state.level));
          tab.textContent = lv === 'platform' ? `平台型号 (${pCount})` : lv === 'sku' ? `SKU (${sCount})` : `全部 (${pCount + sCount})`;
        });
      }
      let loaded = first.list.length;
      let total = first.total;
      ui.modelOptions.replaceChildren();
      ui.pickerMessage.textContent = loaded ? '' : query ? '未找到对应型号，可更换关键词。' : '该品牌暂未收录型号资料。';
      ui.pickerMessage.hidden = loaded > 0;
      const fragment = document.createDocumentFragment();
      appendModels(first.list, fragment);
      if (loaded >= total) { ui.modelOptions.append(fragment); return; }
      const more = element('button', 'model-option model-more'); more.type = 'button';
      const describeMore = () => { more.textContent = `加载更多（已显示 ${loaded} / ${total}）`; more.disabled = false; };
      describeMore();
      more.addEventListener('click', async () => {
        more.disabled = true; more.textContent = '正在读取…';
        try {
          const next = await fetchPage(loaded);
          if (version !== state.version || controller !== controllers.models || controller.signal.aborted || brandId !== state.brandId || ui.picker.hidden) return;
          const page = document.createDocumentFragment();
          appendModels(next.list, page);
          ui.modelOptions.insertBefore(page, more);
          loaded += next.list.length; total = next.total;
          if (!next.list.length || loaded >= total) more.remove(); else describeMore();
        } catch (error) {
          more.disabled = false; more.textContent = '加载更多失败，点击重试';
        }
      });
      ui.modelOptions.append(fragment, more);
    } catch (error) {
      if (version === state.version && controller === controllers.models && (!controller.signal.aborted || error.isTimeout)) ui.pickerMessage.textContent = errorMessage(error);
    }
  }
  function returnToModelPicker() {
    if (state.matchMode !== 'catalog') return;
    stopEnrichmentPolling();
    const version = ++state.version;
    clearTimeout(searchTimer);
    for (const key of Object.keys(controllers)) { controllers[key]?.abort(); controllers[key] = null; }
    setBusy(false); showMessage('');
    const cnBackUrl = officialUrl(state.brandId, brandFor(state.brandId)?.warrantyUrl);
    const glBackUrl = officialUrl(state.brandId, brandFor(state.brandId)?.globalWarrantyUrl, 'global_warranty');
    setLink(ui.lookupHelp, cnBackUrl);
    if (ui.lookupHelpGlobal) setLink(ui.lookupHelpGlobal, glBackUrl && glBackUrl !== cnBackUrl ? glBackUrl : null);
    openModelPicker(version);
  }
  async function selectModel(id, mode, version, identifiedModel = null, identifiedEnrichment = null) {
    stopEnrichmentPolling();
    setBusy(true);
    ui.modelSearch.disabled = true;
    ui.modelOptions.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      let model = mode === 'serial' ? identifiedModel : null;
      let enrichment = identifiedEnrichment;
      if (!model) {
        const controller = new AbortController(); controllers.model = controller;
        const data = await api(`/api/models/${encodeURIComponent(id)}`, {}, controller);
        model = data.model;
        enrichment = data.enrichment;
        if (!model?.id) throw new Error('该型号资料暂时不可用。');
      }
      if (version !== state.version) return;
      state.model = model; if (mode !== 'catalog') state.brandId = model.brandId || state.brandId; state.matchMode = mode;
      if (mode === 'catalog') { state.device = null; state.warranty = null; }
      ui.picker.hidden = true; ui.lookupHelp.hidden = true; if (ui.lookupHelpGlobal) ui.lookupHelpGlobal.hidden = true; ui.result.hidden = false; ui.catalogBack.hidden = mode !== 'catalog'; ui.app.classList.remove('is-home'); showMessage('');
      const firstImg = Array.isArray(model.images) ? model.images.find(item => item && safeUrl(item.url)) : null;
      state.imageKind = firstImg ? imageKind(firstImg.kind) : 'screws';
      if (!imageLabels[state.imageKind]) state.imageKind = 'screws';
      state.showAllComments = false; ui.commentText.value = ''; ui.commentMessage.textContent = ''; ui.commentMessage.classList.remove('is-error');
      renderModel(model); loadComments(model.id, version);
      startEnrichmentPolling(enrichment,version);
    } catch (error) {
      if (version === state.version) {
        showMessage(errorMessage(error), true);
        if (mode === 'catalog' && !ui.picker.hidden) await searchModels(ui.modelSearch.value.trim(), version);
      }
    }
    finally {
      if (version === state.version) {
        setBusy(false); ui.modelSearch.disabled = false;
        ui.modelOptions.querySelectorAll('button').forEach(button => { button.disabled = false; });
      }
    }
  }
  function textValue(value) { return typeof value === 'string' && value.trim() ? value : '待确认'; }
  function shortValue(value) { return typeof value === 'string' && value.trim() ? value.split(/[（(；;]/, 1)[0].trim() || value.trim() : ''; }
  function shortMaterial(value) { return shortValue(value) || '待确认'; }
  function explicitGpuType(...values) {
    if (values.includes('discrete')) return 'discrete';
    return values.includes('integrated') ? 'integrated' : null;
  }
  function isIntegratedGpuMaterial(value) {
    return typeof value === 'string' && /^(?:集显|集成显卡|核显|无独显|integrated\s+(?:graphics|gpu)\b)/i.test(value.trim());
  }
  function gpuMaterialValue(model, configuration) {
    const type = explicitGpuType(model.gpuType, configuration?.gpuType);
    if (type === 'integrated') return '无';
    const material = typeof model.gpuTim === 'string' ? model.gpuTim.trim() : null;
    const integratedMaterial = isIntegratedGpuMaterial(material);
    if (type === 'discrete') return integratedMaterial || material === '无' ? null : material;
    return integratedMaterial ? '无' : material === '无' ? null : material;
  }
  function setSpecValue(node, value) {
    node.textContent = value;
    node.classList.toggle('is-muted', value === '待确认');
  }
  function renderMaterial(node, value) {
    const text = shortMaterial(value).replace(/^官方维修参考[：:]\s*/, '');
    setSpecValue(node, text);
  }
  function slotValue(value, type) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return '待确认';
    let label = (typeof type === 'string' ? type.trim() : '').replace(/[®™]/g, '').replace(new RegExp(`^${value}\\s*个\\s*`), '');
    const counts = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16};
    const repeated = /^(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen)\s+(?:[x×]\s*)?(.+?)\s+(?:slots?|sockets?)(?=$|[\s,，;；.(（:：])/i.exec(label);
    if (repeated) {
      const count = /^\d+$/.test(repeated[1]) ? Number(repeated[1]) : counts[repeated[1].toLowerCase()];
      const remainder = label.slice(repeated[0].length);
      // Remove only an agreeing, single slot-count phrase. A layout with per-slot
      // counts or configuration alternatives keeps its full original wording.
      if (count === value && !/\b(?:and|or|slots?|sockets?)\b|二选一|互斥/i.test(repeated[2] + remainder)) label = repeated[2] + remainder;
    }
    return `${value} 个${label ? ' ' + label : ''}`;
  }
  function connectorLabel(connector) {
    if (typeof connector === 'string') return textValue(connector);
    if (connector && typeof connector === 'object') return textValue(connector.label || connector.name || connector.type);
    return '待确认';
  }
  function imageKind(value) {
    const names = { screw: 'screws', screws: 'screws', screw_positions: 'screws', cover_cables: 'cables', cable: 'cables', cables: 'cables', battery: 'battery', battery_connector: 'battery', thermal: 'thermal', thermal_locations: 'thermal' };
    return names[value] || value;
  }
  function modelImages() { return Array.isArray(state.model?.images) ? state.model.images.filter(item => item && safeUrl(item.url)) : []; }
  function renderModel(model, preserveView = false, previous = null) {
    const sourcesOpen = ui.sourcesDetails.open;
    ui.modelTitle.textContent = state.device?.displayName || model.displayName || model.modelCode || '设备资料';
    const modelCode = state.device?.modelCode === state.device?.displayName ? state.device?.manufacturerSku : state.device?.modelCode;
    ui.modelSubtitle.textContent = [modelCode || model.modelCode, model.year].filter(Boolean).join(' · ');
    if (ui.parentPlatformLink) {
      const parent = model.parentPlatform;
      ui.parentPlatformLink.hidden = !parent?.id;
      ui.parentPlatformLink.dataset.parentId = parent?.id || '';
      ui.parentPlatformLink.textContent = parent?.id ? `查看所属平台：${parent.displayName || parent.id} ›` : '';
    }
    ui.matchLabel.textContent = state.matchMode === 'catalog' ? '浏览型号资料 · 未核对当前设备' : state.device?.displayName && state.device.displayName !== model.displayName ? `序列号匹配 · 资料型号：${model.displayName}` : '序列号匹配';
    const primaryWarranty = officialUrl(model.brandId, state.warranty?.sourceUrl || model.warrantyUrl || brandFor(model.brandId)?.warrantyUrl);
    setLink(ui.warranty, primaryWarranty);
    const globalWarranty = officialUrl(model.brandId, brandFor(model.brandId)?.globalWarrantyUrl, 'global_warranty');
    setLink(ui.warrantyGlobal, globalWarranty && globalWarranty !== primaryWarranty ? globalWarranty : null);
    const configuration = state.matchMode === 'catalog' ? null : state.device?.configuration;
    const configurationText = [configuration?.cpu, configuration?.gpu, configuration?.memory, configuration?.storage].filter(Boolean).join(' · ');
    ui.configuration.textContent = configurationText ? `出厂配置：${configurationText}` : '';
    ui.configuration.hidden = !configurationText;
    setLink(ui.configurationLink, state.matchMode !== 'catalog' && model.brandId === 'lenovo' ? officialUrl(model.brandId, null, 'configuration') : null);
    if (!preserveView) renderWarranty();
    renderMaterial(ui.cpu, model.cpuTim); renderMaterial(ui.gpu, gpuMaterialValue(model, configuration));
    setSpecValue(ui.inverted, model.invertedMotherboard === true ? '是' : model.invertedMotherboard === false ? '否' : '待确认');
    setSpecValue(ui.battery, connectorLabel(model.batteryConnector));
    setSpecValue(ui.memory, slotValue(model.memorySlotsTotal ?? configuration?.memorySlotsTotal, model.memoryType));
    setSpecValue(ui.ssd, slotValue(model.ssdSlotsTotal, model.ssdType));
    const storageConditions = typeof model.ssdType === 'string' ? model.ssdType.split(/[；;]/).filter(part => /互斥|二选一/.test(part)).join('；') : '';
    ui.slotNote.textContent = [model.memorySlotsScope ? `内存：${model.memorySlotsScope}` : '',storageConditions ? `存储布局：${storageConditions}` : ''].filter(Boolean).join(' ');
    ui.slotNote.hidden = !ui.slotNote.textContent;
    if (!preserveView || JSON.stringify(previous?.batteryConnector) !== JSON.stringify(model.batteryConnector)) renderConnector();
    if (!preserveView || JSON.stringify(previous?.images) !== JSON.stringify(model.images)) renderDiagram();
    renderResources(model);
    renderBoardInfo(model);
    if (preserveView) ui.sourcesDetails.open = sourcesOpen;
  }
  function renderBoardInfo(model) {
    if (!ui.boardPanel) return;
    const boardParts = [model.boardNumber ? `板号：${model.boardNumber}` : '', model.boardRevision ? `版本：${model.boardRevision}` : ''].filter(Boolean);
    ui.boardMeta.textContent = boardParts.join(' · ');
    ui.boardMeta.hidden = !boardParts.length;
    ui.biosKeys.replaceChildren();
    const bios = model.biosKeys && typeof model.biosKeys === 'object' ? model.biosKeys : null;
    const biosItems = [['BIOS 设置', bios?.setup], ['启动菜单', bios?.bootMenu], ['系统恢复', bios?.recovery]].filter(([, v]) => typeof v === 'string' && v.trim());
    for (const [label, val] of biosItems) {
      if (val.length <= 24) {
        const chip = element('span', 'bios-chip', label + ' ');
        chip.append(element('kbd', '', val));
        ui.biosKeys.append(chip);
      } else {
        const row = element('div', 'bios-row');
        row.append(element('span', 'bios-label', label), element('span', 'bios-text', val));
        ui.biosKeys.append(row);
      }
    }
    ui.biosKeys.hidden = !biosItems.length;
    ui.boardDocs.replaceChildren();
    const kindLabels = { schematic: '原理图', boardview: '点位图', bios: 'BIOS', bios_dump: 'BIOS', service_manual: '维修手册', spec_sheet: '规格书', user_guide: '用户指南', diagnostic_codes: '诊断码' };
    const docs = Array.isArray(model.boardDocuments) ? model.boardDocuments : [];
    const seenDocs = new Set();
    for (const doc of docs) {
      const link = externalLink(doc?.url, `${doc?.title || '技术文档'} ↗`);
      if (!link || seenDocs.has(link.href)) continue;
      seenDocs.add(link.href);
      const row = element('div', 'resource-link'), content = element('div');
      if (doc.kind && kindLabels[doc.kind]) {
        const kindClass = doc.kind === 'schematic' ? 'kind-schematic' : doc.kind === 'boardview' ? 'kind-boardview' : (doc.kind === 'bios' || doc.kind === 'bios_dump') ? 'kind-bios' : 'kind-manual';
        content.append(element('span', `board-doc-kind ${kindClass}`, kindLabels[doc.kind]));
      }
      content.append(link);
      if (doc.scope) content.append(element('p', 'resource-timestamp', doc.scope));
      row.append(resourceIcon('doc'), content);
      ui.boardDocs.append(row);
    }
    ui.diagList.replaceChildren();
    const diags = Array.isArray(model.diagnosticCodes) ? model.diagnosticCodes.filter(d => d?.code) : [];
    for (const diag of diags) {
      const row = element('div', 'diag-item');
      row.append(element('span', 'diag-code', diag.code));
      row.append(document.createTextNode(diag.description || ''));
      const src = externalLink(diag.sourceUrl, ' 来源 ↗');
      if (src) row.append(src);
      ui.diagList.append(row);
    }
    ui.diagSummary.textContent = `故障诊断码（${diags.length}）`;
    ui.diagDetails.hidden = !diags.length;
    ui.diagDetails.open = false;
    ui.boardPanel.hidden = !boardParts.length && !biosItems.length && !ui.boardDocs.children.length && !diags.length;
  }
  function renderWarranty() {
    const warranty = state.matchMode === 'catalog' ? null : state.warranty;
    const labels = { active: '保修中', expired: '已过保', unknown: '状态待确认' };
    const summaryText = state.matchMode === 'catalog' ? '保修：待官网核验' : warranty?.reasonCode === 'verification_required' ? '保修：官网查看' : warranty ? `${labels[warranty.status] || labels.unknown}${warranty.endDate ? ' · ' + warranty.endDate + ' 到期' : ''}` : '保修：暂未查到';
    ui.warrantySummary.textContent = summaryText;
    ui.warrantySummary.classList.remove('is-active', 'is-expired', 'is-unknown');
    ui.warrantySummary.classList.add(warranty?.status === 'active' ? 'is-active' : warranty?.status === 'expired' ? 'is-expired' : 'is-unknown');
    ui.warrantyCoverages.replaceChildren(); ui.warrantyDetails.open = false;
    const coverages = Array.isArray(warranty?.coverages) ? warranty.coverages : [];
    ui.warrantyDetails.hidden = !coverages.length;
    for (const coverage of coverages) {
      const row = element('div', 'warranty-coverage');
      row.append(element('strong', '', coverage.name || '保修服务'));
      row.append(element('p', '', [coverage.startDate, coverage.endDate].filter(Boolean).join(' — ') || '日期暂未提供'));
      const serviceLabels = { active: '服务有效', expired: '服务已结束', unknown: '状态待确认' };
      const typeLabel = coverage.type === 'service' ? '其他服务' : coverage.type === 'extension' ? '延长保修' : '标准保修';
      row.append(element('p', '', `${typeLabel} · ${(coverage.type === 'service' ? serviceLabels : labels)[coverage.status] || labels.unknown}`));
      if (coverage.description) row.append(element('p', 'coverage-description', coverage.description));
      for (const [key, label] of [['parts', '部件'], ['labor', '人工'], ['onsite', '上门']]) {
        const dates = [coverage[key]?.startDate, coverage[key]?.endDate].filter(Boolean).join(' — ');
        if (dates && dates !== [coverage.startDate, coverage.endDate].filter(Boolean).join(' — ')) row.append(element('p', '', `${label}：${dates}`));
      }
      ui.warrantyCoverages.append(row);
    }
  }
  function renderConnector() {
    closeConnector(); ui.connectorMedia.replaceChildren();
    const connector = state.model?.batteryConnector;
    const object = connector && typeof connector === 'object' ? connector : {};
    const batteryImage = modelImages().find(item => imageKind(item.kind) === 'battery');
    const animationUrl = safeUrl(object.animationUrl);
    const diagramUrl = safeUrl(object.imageUrl) || safeUrl(object.diagramUrl) || safeUrl(batteryImage?.url);
    const label = connectorLabel(connector);
    const hasLabel = !/^(待确认|未知|未确认|未核实|unknown)$/i.test(label.trim());
    const hasConnector = Boolean(hasLabel || animationUrl || diagramUrl || object.description?.trim());
    ui.connectorGroup.hidden = !hasConnector;
    ui.connectorGroup.parentElement.classList.toggle('without-connector', !hasConnector);
    ui.battery.textContent = hasLabel ? label : '查看资料';
    ui.connectorHelp.hidden = !animationUrl && !diagramUrl;
    if (animationUrl) {
      if (/\.(mp4|webm)(?:[?#]|$)/i.test(animationUrl)) { const video = element('video'); video.src = animationUrl; video.muted = true; video.loop = true; video.playsInline = true; video.preload = 'metadata'; video.controls = true; video.setAttribute('aria-label', '该型号电池接口操作资料'); ui.connectorMedia.append(video); }
      else { const image = element('img'); image.src = animationUrl; image.alt = '该型号电池接口资料'; ui.connectorMedia.append(image); }
    } else if (diagramUrl) { const image = element('img'); image.src = diagramUrl; image.alt = '该型号电池接口配图'; ui.connectorMedia.append(image); }
    ui.connectorCaption.textContent = object.description || object.caption || batteryImage?.caption || '';
  }
  function renderDiagram() {
    const imgs = modelImages();
    const availableKinds = new Set(imgs.map(image => imageKind(image.kind)));
    const item = imgs.find(image => imageKind(image.kind) === state.imageKind);
    ui.tabs.querySelectorAll('[role="tab"]').forEach(tab => {
      const kind = tab.dataset.imageKind;
      const active = kind === state.imageKind;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle('has-image', availableKinds.has(kind));
    });
    ui.diagramContent.setAttribute('aria-labelledby', `tab-${state.imageKind}`);
    ui.figure.hidden = !item; ui.diagramEmpty.hidden = Boolean(item);
    ui.diagramEmptyText.textContent = `暂无${imageLabels[state.imageKind]}配图`;
    if (item) { ui.image.src = safeUrl(item.url); ui.image.alt = item.caption || `${ui.modelTitle.textContent} · ${imageLabels[state.imageKind]}`; ui.caption.textContent = item.caption || ''; }
    else { ui.image.removeAttribute('src'); ui.image.alt = ''; ui.caption.textContent = ''; }
  }
  function resourceIcon(kind) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('fill', 'none'); icon.setAttribute('aria-hidden', 'true'); icon.classList.add('resource-icon');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('stroke', 'currentColor'); path.setAttribute('stroke-width', '1.6'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('d', kind === 'video' ? 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM10 8l6 4-6 4V8Z' : 'M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5ZM14 3v5h5M9 12h6M9 16h6'); icon.append(path); return icon;
  }
  function renderResources(model) {
    ui.resources.replaceChildren(); ui.sources.replaceChildren(); ui.specDetails.replaceChildren();
    const descriptions = [
      ['适用范围', model.configurationScope], ['CPU 用料资料', model.cpuTim], ['GPU 用料资料', model.gpuTim],
      ['内存插槽规格', model.memoryType], ['SSD 插槽规格', model.ssdType],
      ['电池接口说明', typeof model.batteryConnector === 'object' && model.batteryConnector ? model.batteryConnector.description : null]
    ];
    for (const [label, value] of descriptions) if (typeof value === 'string' && value.trim()) ui.specDetails.append(element('p', '', `${label}：${value}`));
    const resources = Array.isArray(model.resources) ? model.resources : [];
    let count = 0;
    const resourceUrls = new Set();
    for (const resource of resources) {
      const title = String(resource.title || (resource.kind === 'video' ? '拆机视频' : '维修资料')).replace(/[（(][^）)]*(?:PDF|印刷|第)[^）)]*页[^）)]*[）)]/gi, '').trim();
      const link = externalLink(resource.url, `${title} ↗`);
      if (!link || resourceUrls.has(link.href)) continue;
      resourceUrls.add(link.href);
      const row = element('div', 'resource-link'), content = element('div'); content.append(link);
      row.append(resourceIcon(resource.kind), content); ui.resources.append(row); count += 1;
    }
    if (!count) ui.resources.append(element('p', 'muted-empty', '暂无对应型号的拆机资料'));
    const sources = Array.isArray(model.sources) ? model.sources : [];
    for (const source of sources) {
      const item = element('li');
      if (typeof source === 'string') { const link = externalLink(source, source); if (link) item.append(link); else item.textContent = source; }
      else if (source && typeof source === 'object') {
        const link = externalLink(source.url, source.title || source.name || '查看来源');
        if (link) item.append(link); else item.textContent = source.title || source.name || '';
        if (source.scope) item.append(element('p', 'source-scope', source.scope));
        if (source.evidenceLevel === 'community_guide') {
          const attribution = element('p', 'source-scope');
          attribution.append(externalLink('https://www.ifixit.com/', 'iFixit'), ' · ',
            externalLink('https://creativecommons.org/licenses/by-nc-sa/3.0/', 'CC BY-NC-SA 3.0'));
          item.append(attribution);
        }
      }
      if (item.textContent) ui.sources.append(item);
    }
    ui.sourcesDetails.hidden = !ui.sources.children.length && !ui.specDetails.children.length; ui.sourcesDetails.open = false;
  }
  function renderComments(comments) {
    ui.comments.replaceChildren();
    ui.commentUndo.hidden = !deletedComments.has(state.model?.id);
    const activeComments = comments.filter(item => !item.deletedAt);
    if (!activeComments.length) { ui.comments.append(element('p', 'muted-empty', '暂无维修补充')); return; }
    const visible = state.showAllComments ? activeComments : activeComments.slice(0, 5);
    for (const comment of visible) {
      const article = element('article', 'comment'); article.append(element('p', 'comment-text', comment.text || ''));
      const date = new Date(comment.createdAt);
      const time = Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
      const footer = element('div', 'comment-footer');
      footer.append(element('p', 'comment-meta', [comment.nickname || '访客', time, comment.updatedAt ? '已编辑' : ''].filter(Boolean).join(' · ')));
      const actions = element('div', 'comment-actions');
      const edit = element('button', 'comment-action', '编辑'), remove = element('button', 'comment-action', '删除');
      edit.type = remove.type = 'button';
      edit.disabled = remove.disabled = commentActions.has(`${state.model?.id}:${comment.id}`);
      edit.addEventListener('click', () => openCommentEditor(article, comment));
      remove.addEventListener('click', async () => { remove.disabled = true; await changeComment(comment, 'delete', {}); remove.disabled = false; });
      actions.append(edit, remove); footer.append(actions); article.append(footer); ui.comments.append(article);
    }
    if (!state.showAllComments && activeComments.length > visible.length) {
      const more = element('button', 'comments-more', `展开其余 ${activeComments.length - visible.length} 条维修补充`);
      more.type = 'button';
      more.addEventListener('click', () => { state.showAllComments = true; renderComments(comments); });
      ui.comments.append(more);
    }
  }
  function currentCommentView(modelId, version) { return version === state.version && state.model?.id === modelId; }
  function bumpCommentEpoch(modelId) { commentEpochs.set(modelId, (commentEpochs.get(modelId) || 0) + 1); }
  function commentMessage(text, error = false) { ui.commentMessage.textContent = text; ui.commentMessage.classList.toggle('is-error', error); }
  function openCommentEditor(article, comment) {
    if (!state.model || article.querySelector('form')) return;
    controllers.comments?.abort();
    const original = [...article.children]; original.forEach(node => { node.hidden = true; });
    const form = element('form', 'comment-edit-form'); form.noValidate = true;
    const nickname = element('input', 'comment-edit-nickname'); nickname.type = 'text'; nickname.maxLength = 30;
    nickname.placeholder = '昵称（选填）'; nickname.setAttribute('aria-label', '编辑昵称'); nickname.value = comment.nickname || '';
    const text = element('textarea', 'comment-edit-text'); text.maxLength = 1000; text.rows = 3;
    text.setAttribute('aria-label', '编辑维修补充'); text.value = comment.text || '';
    const buttons = element('div', 'comment-edit-actions');
    const save = element('button', 'comment-action', '保存'), cancel = element('button', 'comment-action', '取消');
    save.type = 'submit'; cancel.type = 'button'; buttons.append(save, cancel);
    cancel.addEventListener('click', () => { form.remove(); original.forEach(node => { node.hidden = false; }); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!text.value.trim()) { commentMessage('请输入维修补充。', true); text.focus(); return; }
      for (const node of [nickname, text, save, cancel]) node.disabled = true;
      save.textContent = '保存中…';
      await changeComment(comment, 'edit', { text: text.value.trim(), nickname: nickname.value.trim() });
      for (const node of [nickname, text, save, cancel]) node.disabled = false;
      save.textContent = '保存';
    });
    form.append(nickname, text, buttons); article.append(form); text.focus();
  }
  async function changeComment(comment, action, body) {
    if (!state.model) return;
    const modelId = state.model.id, version = state.version, key = `${modelId}:${comment.id}`;
    if (commentActions.has(key)) return;
    commentActions.add(key);
    let changed = null;
    try {
      const data = await api(`/api/models/${encodeURIComponent(modelId)}/comments/${encodeURIComponent(comment.id)}/${action}`, { method: 'POST', body: JSON.stringify(body) });
      if (!data.comment?.id) throw new Error('操作未完成，请重试。');
      changed = data.comment; bumpCommentEpoch(modelId);
      const next = (commentsCache.get(modelId) || []).filter(item => item.id !== changed.id && !item.deletedAt);
      if (!changed.deletedAt) next.push(changed);
      next.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      commentsCache.set(modelId, next.slice(0, 20));
      if (action === 'delete') deletedComments.set(modelId, changed);
      else if (deletedComments.get(modelId)?.id === changed.id) deletedComments.delete(modelId);
    } catch (error) { if (currentCommentView(modelId, version)) commentMessage(errorMessage(error), true); }
    finally { commentActions.delete(key); }
    if (changed && currentCommentView(modelId, version)) {
      renderComments(commentsCache.get(modelId) || []);
      commentMessage(action === 'delete' ? '已删除' : action === 'restore' ? '已恢复' : '已保存');
      loadComments(modelId, version);
    } else if (changed && state.model?.id === modelId) loadComments(modelId, state.version);
  }
  async function loadComments(modelId, version) {
    const cached = commentsCache.get(modelId);
    if (cached) renderComments(cached);
    else ui.comments.replaceChildren(element('p', 'muted-empty', '正在读取维修补充…'));
    controllers.comments?.abort();
    const controller = new AbortController(); controllers.comments = controller;
    const epoch = commentEpochs.get(modelId) || 0;
    try {
      const data = await api(`/api/models/${encodeURIComponent(modelId)}/comments`, {}, controller);
      if (!currentCommentView(modelId, version) || controller !== controllers.comments) return;
      if (epoch !== (commentEpochs.get(modelId) || 0)) { loadComments(modelId, version); return; }
      const comments = Array.isArray(data.comments) ? data.comments.filter(item => !item.deletedAt) : [];
      if (comments.some(item => item.id === deletedComments.get(modelId)?.id)) deletedComments.delete(modelId);
      commentsCache.set(modelId, comments); renderComments(comments);
    } catch (error) { if (currentCommentView(modelId, version) && controller === controllers.comments && (!controller.signal.aborted || error.isTimeout)) ui.comments.replaceChildren(element('p', 'muted-empty', errorMessage(error))); }
  }
  async function postComment(event) {
    event.preventDefault();
    if (!state.model || state.commentBusy) return;
    const text = ui.commentText.value.trim();
    if (!text) { ui.commentMessage.textContent = '请先输入维修补充。'; ui.commentMessage.classList.add('is-error'); ui.commentText.focus(); return; }
    const modelId = state.model.id, version = state.version, request = ++state.commentRequest;
    state.commentBusy = true; ui.commentSubmit.disabled = true; ui.commentSubmit.textContent = '发布中…'; ui.commentMessage.textContent = ''; ui.commentMessage.classList.remove('is-error');
    try {
      const data = await api(`/api/models/${encodeURIComponent(modelId)}/comments`, { method: 'POST', body: JSON.stringify({ text, nickname: ui.commentNickname.value.trim() }) });
      if (!data.comment) throw new Error('发布未完成，请稍后重试。');
      bumpCommentEpoch(modelId);
      const comments = [data.comment, ...(commentsCache.get(modelId) || [])]; commentsCache.set(modelId, comments);
      if (version !== state.version || state.model?.id !== modelId) { if (state.model?.id === modelId) loadComments(modelId, state.version); return; }
      renderComments(comments); ui.commentText.value = ''; ui.commentMessage.textContent = '已发布'; loadComments(modelId, version);
    } catch (error) { if (version === state.version && state.model?.id === modelId) { ui.commentMessage.textContent = errorMessage(error); ui.commentMessage.classList.add('is-error'); } }
    finally { if (request === state.commentRequest) { state.commentBusy = false; ui.commentSubmit.disabled = false; ui.commentSubmit.textContent = '发布'; } }
  }

  ui.form.addEventListener('submit', identify);
  ui.serial.addEventListener('input', () => { resetView(); showMessage(''); updateAutoBrand(); });
  ui.brand.addEventListener('change', () => { resetView(); showMessage(''); updateAutoBrand(); });
  ui.modelSearch.addEventListener('input', () => {
    clearTimeout(searchTimer); controllers.models?.abort();
    const version = state.version, query = ui.modelSearch.value.trim();
    searchTimer = setTimeout(() => searchModels(query, version), 250);
  });
  ui.catalogBack.addEventListener('click', returnToModelPicker);
  ui.parentPlatformLink?.addEventListener('click', () => {
    const parentId = ui.parentPlatformLink.dataset.parentId;
    if (!parentId || state.queryBusy) return;
    const nextVersion = ++state.version;
    stopEnrichmentPolling();
    for (const key of ['models', 'model', 'comments']) { controllers[key]?.abort(); controllers[key] = null; }
    selectModel(parentId, 'catalog', nextVersion);
  });
  ui.tabs.addEventListener('click', event => { const tab = event.target.closest('[data-image-kind]'); if (tab) { state.imageKind = tab.dataset.imageKind; renderDiagram(); } });
  ui.tabs.addEventListener('keydown', event => {
    const tabs = [...ui.tabs.querySelectorAll('[role="tab"]')]; const index = tabs.indexOf(document.activeElement);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    state.imageKind = tabs[next].dataset.imageKind; renderDiagram(); tabs[next].focus();
  });
  function openConnector() { if (ui.connectorHelp.hidden) return; clearTimeout(connectorTimer); ui.connectorPopover.hidden = false; ui.connectorHelp.setAttribute('aria-expanded', 'true'); if (!matchMedia('(prefers-reduced-motion: reduce)').matches) ui.connectorMedia.querySelector('video')?.play().catch(() => {}); }
  ui.connectorHelp.addEventListener('click', openConnector);
  ui.connectorGroup.addEventListener('mouseenter', () => { if (matchMedia('(hover: hover)').matches) openConnector(); });
  ui.connectorGroup.addEventListener('mouseleave', () => { connectorTimer = setTimeout(closeConnector, 120); });
  ui.connectorHelp.addEventListener('focus', openConnector);
  ui.connectorGroup.addEventListener('focusout', event => { if (!ui.connectorGroup.contains(event.relatedTarget)) closeConnector(); });
  function closeLightbox() { if (!ui.lightbox) return; ui.lightbox.hidden = true; ui.lightboxImage.removeAttribute('src'); }
  ui.image.addEventListener('click', () => { if (!ui.image.src || !ui.lightbox) return; ui.lightboxImage.src = ui.image.src; ui.lightboxImage.alt = ui.image.alt; ui.lightboxCaption.textContent = ui.caption.textContent; ui.lightbox.hidden = false; });
  ui.lightboxClose?.addEventListener('click', closeLightbox);
  ui.lightbox?.addEventListener('click', event => { if (event.target === ui.lightbox) closeLightbox(); });
  ui.levelTabs?.addEventListener('click', event => {
    const tab = event.target.closest('[data-level]');
    if (!tab || tab.dataset.level === state.level) return;
    state.level = tab.dataset.level;
    ui.levelTabs.querySelectorAll('[data-level]').forEach(btn => btn.setAttribute('aria-selected', String(btn.dataset.level === state.level)));
    searchModels(ui.modelSearch.value.trim(), state.version);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeConnector(); closeLightbox(); } });
  document.addEventListener('click', event => { if (!ui.connectorGroup.contains(event.target)) closeConnector(); });
  ui.image.addEventListener('error', () => { ui.figure.hidden = true; ui.diagramEmpty.hidden = false; ui.diagramEmptyText.textContent = '配图暂时无法加载'; });
  ui.commentForm.addEventListener('submit', postComment);
  window.addEventListener('pagehide',stopEnrichmentPolling);
  ui.commentUndo.addEventListener('click', async () => {
    const comment = deletedComments.get(state.model?.id);
    if (!comment) return;
    ui.commentUndo.disabled = true;
    await changeComment(comment, 'restore', {});
    ui.commentUndo.disabled = false;
  });
  loadConfig().catch(() => { showMessage('查询服务暂时不可用，请稍后重试。', true); });
})();
