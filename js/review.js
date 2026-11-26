/* Modal "Revisar com IA": aba Revisar (modelo, modo, campo Feature, resultado) e aba Provedores
 * (token e até três modelos por provedor, salvos só no navegador).
 *
 * O app.js chama Review.init({ getSubject, jumpTo, toast, errorMessage }):
 *   getSubject() → { key, label, message, repo, changes } do que o painel mostra, ou null;
 *   jumpTo(path, line) leva ao arquivo/linha no painel de diffs.
 * A lógica de provedores, prompt e resposta fica em js/ai.js.
 */
(function () {
  'use strict';

  const { t } = I18n;
  const esc = Diff.escapeHtml;
  const $ = (id) => document.getElementById(id);

  let el = null, ctx = null, settings = null;
  let running = null;        // { ctrl, key, label, model, started, timer }
  const results = new Map(); // key do assunto → último resultado (ou erro)
  // key do assunto → caminhos desmarcados. Guarda as exclusões (e não a seleção) porque o
  // padrão é tudo marcado; vale durante a sessão.
  const excluded = new Map();
  let listedKey = null;      // assunto cuja lista de arquivos está renderizada
  let saveTimer = 0;

  const providerName = (id) => AI.PROVIDERS[id].name;
  const choiceValue = (c) => c.provider + '\n' + c.model;
  const fmtNum = (n) => new Intl.NumberFormat(I18n.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n);

  /* ---------- inicialização ---------- */

  function init(options) {
    ctx = options;
    el = {
      btn: $('aiBtn'), dialog: $('aiDialog'), tabs: $('aiTabs'), close: $('aiClose'),
      reviewTab: $('aiReviewTab'), settingsTab: $('aiSettingsTab'),
      scope: $('aiScope'), model: $('aiModelSelect'), modelRow: $('aiModelRow'), noProvider: $('aiNoProvider'),
      modes: $('aiModes'), featureRow: $('aiFeatureRow'), feature: $('aiFeature'),
      run: $('aiRunBtn'), cancel: $('aiCancelBtn'), progress: $('aiProgress'), result: $('aiResult'),
      files: $('aiFiles'), filesCount: $('aiFilesCount'), filesToggle: $('aiFilesToggle'),
      filesFilter: $('aiFilesFilter'), fileList: $('aiFileList'),
      confirm: $('aiConfirm'), confirmText: $('aiConfirmText'), confirmBtn: $('aiConfirmBtn'), confirmBack: $('aiConfirmBack'),
      providers: $('aiProviders'), saved: $('aiSaved'),
    };
    settings = AI.loadSettings();
    el.feature.value = settings.feature;
    renderProviders();
    bind();
    I18n.onChange(onLocaleChange);
  }

  function bind() {
    el.btn.addEventListener('click', () => open());
    el.close.addEventListener('click', () => el.dialog.close());
    // Clique no fundo (fora da caixa) fecha.
    el.dialog.addEventListener('click', (e) => { if (e.target === el.dialog) el.dialog.close(); });
    el.tabs.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-tab]');
      if (b) showTab(b.dataset.tab);
    });
    el.modes.addEventListener('change', (e) => {
      if (e.target.name !== 'aiMode') return;
      settings.mode = e.target.value;
      AI.saveSettings(settings);
      renderMode();
    });
    el.feature.addEventListener('input', () => {
      settings.feature = el.feature.value;
      scheduleSave(false);
    });
    el.model.addEventListener('change', () => (el.model.dataset.touched = '1'));
    el.fileList.addEventListener('change', (e) => {
      const cb = e.target.closest('input[type="checkbox"][data-path]');
      if (!cb) return;
      const set = excludedSet();
      if (cb.checked) set.delete(cb.dataset.path);
      else set.add(cb.dataset.path);
      updateFilesState();
    });
    el.filesToggle.addEventListener('click', toggleAllFiles);
    el.filesFilter.addEventListener('input', filterFiles);
    el.run.addEventListener('click', () => startReview());
    el.cancel.addEventListener('click', () => running && running.ctrl.abort());
    el.confirmBtn.addEventListener('click', () => answerConfirm(true));
    el.confirmBack.addEventListener('click', () => answerConfirm(false));
    // Fechar a modal com a confirmação aberta equivale a desistir.
    el.dialog.addEventListener('close', () => answerConfirm(false));
    el.reviewTab.addEventListener('click', (e) => {
      const link = e.target.closest('[data-ai-file]');
      const copy = e.target.closest('[data-ai-copy]');
      if (copy) {
        copyReview(copy);
        return;
      }
      if (link) {
        e.preventDefault();
        el.dialog.close();
        ctx.jumpTo(link.dataset.aiFile, +link.dataset.aiLine || 0);
        return;
      }
      if (e.target.closest('[data-ai-settings]')) showTab('settings');
    });
    el.providers.addEventListener('input', onProviderInput);
    el.providers.addEventListener('change', onProviderInput);
    el.providers.addEventListener('click', (e) => {
      const b = e.target.closest('[data-reveal]');
      if (!b) return;
      const input = b.parentElement.querySelector('input');
      input.type = input.type === 'password' ? 'text' : 'password';
    });
  }

  function open(tab) {
    renderReviewTab();
    showTab(tab || (AI.choices(settings).length ? 'review' : 'settings'));
    if (!el.dialog.open) el.dialog.showModal();
  }

  function showTab(tab) {
    for (const b of el.tabs.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === tab);
    el.reviewTab.hidden = tab !== 'review';
    el.settingsTab.hidden = tab !== 'settings';
    if (tab === 'review') renderReviewTab();
  }

  function onLocaleChange() {
    renderProviders();
    if (el.dialog.open) renderReviewTab();
  }

  /* ---------- aba Provedores ---------- */

  function renderProviders() {
    el.providers.innerHTML = AI.PROVIDER_IDS.map((id) => {
      const def = AI.PROVIDERS[id], p = settings.providers[id];
      const models = p.models.map((m, i) =>
        `<div class="ai-model-row">` +
        `<input type="radio" name="aiDefModel-${id}" value="${i}" data-default-model${i === p.defaultModel ? ' checked' : ''} title="${esc(t('ai.defaultModel'))}" aria-label="${esc(t('ai.defaultModel'))}">` +
        `<input type="text" data-model="${i}" value="${esc(m)}" placeholder="${esc(def.models[i] || t('ai.modelPlaceholder'))}" spellcheck="false" autocomplete="off">` +
        `</div>`).join('');
      return `<fieldset class="ai-provider" data-provider="${id}">` +
        `<legend><label><input type="radio" name="aiDefProvider" value="${id}" data-default-provider${id === settings.defaultProvider ? ' checked' : ''}> ` +
        `<strong>${esc(def.name)}</strong> <span class="muted">${esc(def.vendor)}</span></label>` +
        `<span class="ai-key-state" data-key-state></span></legend>` +
        `<label class="ai-field"><span>${esc(t('ai.token'))}</span><span class="ai-token">` +
        `<input type="password" data-token value="${esc(p.token)}" placeholder="${esc(def.tokenHint)}" spellcheck="false" autocomplete="off">` +
        `<button type="button" class="icon-btn" data-reveal title="${esc(t('ai.showToken'))}" aria-label="${esc(t('ai.showToken'))}">👁</button>` +
        `</span></label>` +
        `<div class="ai-field"><span>${esc(t('ai.models'))}</span><div class="ai-models">${models}</div></div>` +
        `<a class="ai-key-link" href="${esc(def.keyUrl)}" target="_blank" rel="noopener noreferrer">${esc(t('ai.getToken'))} ↗</a>` +
        `</fieldset>`;
    }).join('');
    updateKeyStates();
  }

  function updateKeyStates() {
    for (const fs of el.providers.querySelectorAll('.ai-provider')) {
      const has = !!settings.providers[fs.dataset.provider].token;
      const node = fs.querySelector('[data-key-state]');
      node.textContent = has ? '✓ ' + t('ai.tokenSet') : t('ai.tokenMissing');
      node.classList.toggle('ok', has);
    }
  }

  function onProviderInput(e) {
    const fs = e.target.closest('.ai-provider');
    if (!fs) return;
    const p = settings.providers[fs.dataset.provider];
    const tg = e.target;
    if (tg.matches('[data-token]')) p.token = tg.value.trim();
    else if (tg.matches('[data-model]')) p.models[+tg.dataset.model] = tg.value.trim();
    else if (tg.matches('[data-default-model]') && tg.checked) p.defaultModel = +tg.value;
    else if (tg.matches('[data-default-provider]') && tg.checked) settings.defaultProvider = fs.dataset.provider;
    else return;
    updateKeyStates();
    scheduleSave(true);
  }

  // Grava com um pequeno atraso (digitação) e mostra "Salvo" quando é uma mudança de configuração.
  function scheduleSave(showSaved) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      AI.saveSettings(settings);
      if (!showSaved) return;
      el.saved.textContent = '✓ ' + t('ai.saved');
      clearTimeout(el.saved.timer);
      el.saved.timer = setTimeout(() => (el.saved.textContent = ''), 1500);
    }, 300);
  }

  /* ---------- aba Revisar ---------- */

  function renderReviewTab() {
    const subject = ctx.getSubject();
    el.scope.innerHTML = subject
      ? `<span class="muted">${esc(t('ai.scope'))}:</span> <strong>${esc(subject.label)}</strong> ` +
        `<span class="muted">· ${esc(t('ai.files', { count: subject.changes.length }))}</span>`
      : `<span class="muted">${esc(t('ai.noSubject'))}</span>`;

    // Modelos: o padrão vem selecionado; a troca vale só para esta revisão.
    const list = AI.choices(settings);
    const def = AI.defaultChoice(settings);
    const keep = el.model.dataset.touched ? el.model.value : null;
    let h = '';
    for (const id of AI.PROVIDER_IDS) {
      const items = list.filter((c) => c.provider === id);
      if (!items.length) continue;
      h += `<optgroup label="${esc(providerName(id))}">` + items.map((c) =>
        `<option value="${esc(choiceValue(c))}">${esc(c.model)}${c.isDefault ? ' ★' : ''}</option>`).join('') + '</optgroup>';
    }
    el.model.innerHTML = h;
    if (keep && [...el.model.options].some((o) => o.value === keep)) el.model.value = keep;
    else if (def) el.model.value = choiceValue(def);
    el.modelRow.hidden = !list.length;
    el.noProvider.hidden = !!list.length;

    for (const r of el.modes.querySelectorAll('input[name="aiMode"]')) r.checked = r.value === settings.mode;
    renderMode();
    renderFiles(subject);
    renderRunState();
    renderResult();
  }

  function renderMode() {
    el.featureRow.hidden = settings.mode !== 'full';
  }

  /* ---------- seleção de arquivos ---------- */

  function excludedSet(subject = ctx.getSubject()) {
    if (!subject) return new Set();
    let set = excluded.get(subject.key);
    if (!set) excluded.set(subject.key, (set = new Set()));
    return set;
  }

  const selectedCount = (subject) => {
    if (!subject) return 0;
    const set = excludedSet(subject);
    return subject.changes.filter((ch) => !set.has(ch.path)).length;
  };

  const fileStatHTML = (d) => (d && d.kind === 'text'
    ? `<span class="add">+${d.adds}</span> <span class="del">−${d.dels}</span>` : '');

  // A lista só é refeita quando o assunto muda; senão só as marcas e as estatísticas.
  function renderFiles(subject) {
    el.files.hidden = !subject || !subject.changes.length;
    if (!subject) { listedKey = null; return; }
    const set = excludedSet(subject);
    if (listedKey !== subject.key) {
      listedKey = subject.key;
      el.filesFilter.value = '';
      el.fileList.innerHTML = subject.changes.map((ch) => {
        const name = ch.oldPath ? `${ch.oldPath} → ${ch.path}` : ch.path;
        return `<li data-search="${esc(name.toLowerCase())}"><label>` +
          `<input type="checkbox" data-path="${esc(ch.path)}">` +
          `<span class="badge s-${esc(ch.status)}">${esc(ch.status)}</span>` +
          `<span class="ai-file-name" title="${esc(name)}">${esc(name)}</span>` +
          `<span class="ai-file-stat"></span></label></li>`;
      }).join('');
    }
    const stats = el.fileList.querySelectorAll('.ai-file-stat');
    el.fileList.querySelectorAll('input[data-path]').forEach((cb, i) => {
      cb.checked = !set.has(cb.dataset.path);
      stats[i].innerHTML = fileStatHTML(subject.changes[i].diff);
    });
    updateFilesState();
  }

  const visibleBoxes = () => [...el.fileList.querySelectorAll('li:not([hidden]) input[data-path]')];

  function updateFilesState() {
    const subject = ctx.getSubject();
    if (!subject) return;
    el.filesCount.textContent = t('ai.filesCount', { selected: selectedCount(subject), total: subject.changes.length });
    // O botão age sobre os arquivos visíveis (respeita o filtro).
    const boxes = visibleBoxes();
    el.filesToggle.textContent = t(boxes.length && boxes.every((cb) => cb.checked) ? 'ai.filesNone' : 'ai.filesAll');
    el.filesToggle.disabled = !boxes.length;
    renderRunState();
  }

  function toggleAllFiles() {
    const boxes = visibleBoxes();
    const check = !boxes.every((cb) => cb.checked);
    const set = excludedSet();
    for (const cb of boxes) {
      cb.checked = check;
      if (check) set.delete(cb.dataset.path);
      else set.add(cb.dataset.path);
    }
    updateFilesState();
  }

  function filterFiles() {
    const q = el.filesFilter.value.trim().toLowerCase();
    for (const li of el.fileList.children) li.hidden = !!q && !li.dataset.search.includes(q);
    updateFilesState();
  }

  function renderRunState() {
    const subject = ctx.getSubject();
    const busy = !!running;
    const confirming = busy && running.phase === 'confirm';
    const none = !!subject && subject.changes.length > 0 && !selectedCount(subject);
    el.run.disabled = busy || !subject || !subject.changes.length || !AI.choices(settings).length || none;
    el.run.title = none ? t('ai.filesEmpty') : '';
    el.cancel.hidden = !busy || confirming;
    el.progress.hidden = !busy || confirming;
    el.confirm.hidden = !confirming;
    if (busy && !confirming) updateProgress();
  }

  /* ---------- confirmação antes de enviar ---------- */

  let confirmResolve = null;

  // Mostra o que vai ser enviado e espera Enviar/Voltar. Resolve false se a modal fechar.
  function askConfirm({ provider, model, mode, material, prompt, feature }) {
    const tokens = Math.round((prompt.system.length + prompt.user.length) / 4); // estimativa: ~4 caracteres por token
    const files = [t('ai.confirmFiles', { count: material.sent })];
    if (material.fullSent) files.push(t('ai.fullSent', { count: material.fullSent }));
    const unchecked = material.omitted.filter((o) => o.reason === 'excluded').length;
    const skipped = material.omitted.length - unchecked;
    if (unchecked) files.push(t('ai.unchecked', { count: unchecked }));
    if (skipped) files.push(t('ai.omitted', { count: skipped }));
    let h = `<strong>${esc(t('ai.confirmTitle', { provider: providerName(provider), model }))}</strong>` +
      `<p>${esc(t(mode === 'full' ? 'ai.modeFull' : 'ai.modeQuick'))} · ${esc(files.join(' · '))}</p>` +
      `<p class="muted">${esc(t('ai.confirmTokens', { tokens: fmtNum(tokens) }))}</p>`;
    if (mode === 'full' && !feature) h += `<p class="ai-confirm-warn">⚠ ${esc(t('ai.confirmNoFeature'))}</p>`;
    el.confirmText.innerHTML = h;
    renderRunState();
    el.confirmBtn.focus();
    return new Promise((resolve) => { confirmResolve = resolve; });
  }

  function answerConfirm(ok) {
    if (!confirmResolve) return;
    const r = confirmResolve;
    confirmResolve = null;
    r(ok);
  }

  function updateProgress() {
    if (!running) return;
    const seconds = Math.round((Date.now() - running.started) / 1000);
    const text = running.phase === 'collect' ? t('ai.preparing') : t('ai.waiting', { model: running.model, seconds });
    el.progress.innerHTML = `<span class="spinner"></span>${esc(text)}`;
  }

  async function startReview() {
    const subject = ctx.getSubject();
    if (running || !subject) return;
    const [provider, model] = (el.model.value || '').split('\n');
    const mode = settings.mode;
    const feature = mode === 'full' ? el.feature.value.trim() : '';
    const ctrl = new AbortController();
    running = { ctrl, key: subject.key, label: subject.label, model, phase: 'collect', started: Date.now() };
    running.timer = setInterval(updateProgress, 1000);
    results.delete(subject.key);
    renderRunState();
    renderResult();

    const entry = { label: subject.label, provider, model, mode };
    try {
      const material = await AI.collect(subject.repo, subject.changes, mode, { exclude: new Set(excludedSet(subject)) });
      if (ctrl.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (!material.sent) throw new AI.AIError('aiNoChanges');
      const prompt = AI.buildPrompt({ mode, language: languageName(), subject, feature, material });
      running.phase = 'confirm';
      if (!(await askConfirm({ provider, model, mode, material, prompt, feature }))) {
        results.delete(subject.key); // desistiu: nada foi enviado, nada a mostrar
        return;
      }
      running.phase = 'request';
      running.started = Date.now();
      renderRunState();
      const res = await AI.review({ settings, provider, model, prompt, mode, signal: ctrl.signal });
      Object.assign(entry, res, { material, seconds: Math.round((Date.now() - running.started) / 1000) });
      results.set(subject.key, entry);
      if (!el.dialog.open) ctx.toast(t('ai.done'));
    } catch (e) {
      if (Http.isAbort(e)) {
        entry.canceled = true;
        results.set(subject.key, entry);
      } else {
        console.error(e);
        entry.error = ctx.errorMessage(e);
        results.set(subject.key, entry);
        if (!el.dialog.open) ctx.toast(t('ai.failed', { message: entry.error }), 'error');
      }
    } finally {
      clearInterval(running.timer);
      running = null;
      if (el.dialog.open) {
        renderRunState();
        renderResult();
      }
    }
  }

  // Nome do idioma da interface, para a resposta vir nele ("Português (Brasil)").
  function languageName() {
    const cur = I18n.available().find((l) => l.code === I18n.locale);
    return cur ? `${cur.name} (${cur.code})` : 'English';
  }

  /* ---------- resultado ---------- */

  // Texto do modelo: escapado; `código` vira <code> e as quebras de linha são mantidas pelo CSS.
  const richText = (s) => esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>');

  function renderResult() {
    const subject = ctx.getSubject();
    const r = subject && results.get(subject.key);
    if (!r || (running && running.key === subject.key)) {
      el.result.innerHTML = '';
      return;
    }
    const meta = [`${providerName(r.provider)} · ${r.model}`, t(r.mode === 'full' ? 'ai.modeFull' : 'ai.modeQuick')];
    if (r.material) {
      meta.push(t('ai.sent', { count: r.material.sent }));
      if (r.material.fullSent) meta.push(t('ai.fullSent', { count: r.material.fullSent }));
    }
    if (r.usage) meta.push(t('ai.tokens', { input: fmtNum(r.usage.input), output: fmtNum(r.usage.output) }));
    if (r.seconds !== undefined) meta.push(t('ai.elapsed', { seconds: r.seconds }));
    if (r.canceled) {
      el.result.innerHTML = `<p class="muted">${esc(t('ai.canceled'))}</p>`;
      return;
    }
    let h = `<div class="ai-meta">${meta.map(esc).join(' · ')}</div>`;

    if (r.error) {
      el.result.innerHTML = h + `<div class="cmp-box error">${esc(t('ai.failed', { message: r.error }))}</div>`;
      return;
    }
    if (r.material && r.material.omitted.length) {
      const items = r.material.omitted.map((o) => `<li><code>${esc(o.path)}</code> — ${esc(t('ai.reason.' + o.reason))}</li>`).join('');
      h += `<details class="ai-omitted"><summary>${esc(t('ai.omitted', { count: r.material.omitted.length }))}</summary><ul>${items}</ul></details>`;
    }
    if (r.truncated) h += `<div class="cmp-box warn">${esc(t('ai.truncated'))}</div>`;

    const rv = r.review;
    if (!rv) {
      el.result.innerHTML = h + `<div class="ai-result-tools"><button type="button" class="btn" data-ai-copy>${esc(t('ai.copy'))}</button></div>` +
        `<p class="muted">${esc(t('ai.rawTitle'))}</p><pre class="ai-raw">${esc(r.raw)}</pre>`;
      return;
    }
    h += `<div class="ai-result-tools"><button type="button" class="btn" data-ai-copy>${esc(t('ai.copy'))}</button></div>`;
    if (rv.summary) h +=`<div class="ai-summary"><h3>${esc(t('ai.summary'))}</h3><p>${richText(rv.summary)}</p></div>`;

    const by = Object.fromEntries(AI.SEVERITIES.map((s) => [s, rv.findings.filter((f) => f.severity === s)]));
    h += `<div class="ai-counts">` + AI.SEVERITIES.map((s) =>
      `<span class="ai-chip sev-${s}">${esc(t('ai.severity.' + s))} <b>${by[s].length}</b></span>`).join('') + '</div>';
    if (!rv.findings.length) h += `<div class="cmp-box ok"><strong>✓ ${esc(t('ai.noFindings'))}</strong></div>`;

    const paths = new Set(subject.changes.map((c) => c.path));
    for (const s of AI.SEVERITIES) {
      if (!by[s].length) continue;
      h += `<section class="ai-group sev-${s}"><h3>${esc(t('ai.severity.' + s))} (${by[s].length})</h3>` +
        by[s].map((f) => findingHTML(f, paths)).join('') + '</section>';
    }
    el.result.innerHTML = h;
  }

  function findingHTML(f, paths) {
    const where = f.file ? f.file + (f.line ? ':' + f.line : '') : '';
    const loc = !where ? ''
      : paths.has(f.file)
        ? `<a href="#" class="ai-loc" data-ai-file="${esc(f.file)}" data-ai-line="${f.line || ''}">${esc(where)}</a>`
        : `<code class="ai-loc">${esc(where)}</code>`;
    return `<article class="ai-finding">` +
      `<header>${loc}<strong>${richText(f.title)}</strong></header>` +
      (f.detail ? `<p>${richText(f.detail)}</p>` : '') +
      (f.suggestion ? `<p class="ai-suggestion"><span>${esc(t('ai.suggestion'))}:</span> ${richText(f.suggestion)}</p>` : '') +
      `</article>`;
  }

  /* ---------- copiar a revisão ---------- */

  // A revisão inteira em Markdown, pronta para colar num PR, issue ou chat.
  function reviewMarkdown(r) {
    const out = [`# ${t('ai.title')}: ${r.label}`, '', `_${providerName(r.provider)} · ${r.model} · ${t(r.mode === 'full' ? 'ai.modeFull' : 'ai.modeQuick')}_`];
    if (!r.review) return [...out, '', r.raw].join('\n');
    const { summary, findings } = r.review;
    if (summary) out.push('', `## ${t('ai.summary')}`, '', summary);
    if (!findings.length) out.push('', t('ai.noFindings'));
    for (const s of AI.SEVERITIES) {
      const list = findings.filter((f) => f.severity === s);
      if (!list.length) continue;
      out.push('', `## ${t('ai.severity.' + s)} (${list.length})`);
      for (const f of list) {
        const where = f.file ? ` (\`${f.file}${f.line ? ':' + f.line : ''}\`)` : '';
        out.push('', `- **${f.title}**${where}`);
        if (f.detail) out.push(...f.detail.split('\n').map((l) => '  ' + l));
        if (f.suggestion) out.push(`  - ${t('ai.suggestion')}: ` + f.suggestion.split('\n').join('\n    '));
      }
    }
    return out.join('\n');
  }

  function copyReview(btn) {
    const subject = ctx.getSubject();
    const r = subject && results.get(subject.key);
    if (!r) return;
    // O toast fica atrás da modal (camada superior): o retorno aparece no próprio botão.
    const flash = (key) => {
      btn.textContent = t(key);
      clearTimeout(btn.timer);
      btn.timer = setTimeout(() => (btn.textContent = t('ai.copy')), 1500);
    };
    navigator.clipboard.writeText(reviewMarkdown(r)).then(() => flash('toast.copied'), () => flash('toast.copyFailed'));
  }

  window.Review = { init, open };
})();
