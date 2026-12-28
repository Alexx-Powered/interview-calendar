(() => {
  'use strict';

  window.createInterviewEditor = function createInterviewEditor(enabled, onSaved, readParagraphs, paragraphOffset, privacyVersion, storageVersion) {
    const dialog = document.getElementById('record-editor');
    const form = document.getElementById('record-editor-form');
    const fields = document.getElementById('editor-fields');
    const saveButton = document.getElementById('editor-save');
    const cancel = document.getElementById('editor-cancel');
    const help = document.getElementById('editor-help');
    const error = document.getElementById('editor-error');
    const feedback = document.getElementById('save-feedback');
    const feedbackMessage = document.getElementById('save-feedback-message');
    const undoButton = document.getElementById('undo-removal');
    const saveRoute = '/api/interviews';
    const nativeFieldSizing = CSS.supports('field-sizing', 'content');
    const CodeMirror = window.InterviewCodeMirror;
    const markdownViews = [];
    let session;
    let saving = false;
    let feedbackTimer;
    let lastRemoval;

    document.getElementById('offline-edit-hint').hidden = enabled;

    function showFeedback(message, failed = false, removal = null) {
      clearTimeout(feedbackTimer);
      lastRemoval = removal;
      feedbackMessage.textContent = message;
      feedback.dataset.error = String(failed);
      feedback.hidden = false;
      undoButton.hidden = !removal;
      if (!removal) feedbackTimer = setTimeout(() => { feedback.hidden = true; }, failed ? 10000 : 4000);
    }

    async function post(url, payload) {
      if (!enabled || saving) throw new Error('有一项编辑正在保存，请稍候。');
      saving = true;
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, privacyVersion: privacyVersion(), storageVersion }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.message || '保存失败，请确认本地预览仍在运行。');
        if (result.companyPrivacy && result.companyPrivacy.version !== privacyVersion()) {
          throw new Error('公司名称设置已更新。保存结果会在刷新后显示。');
        }
        if (result.kind === 'knowledge-category') return result;
        const markdown = result.markdown ?? payload.markdown.replace(/\r\n?/g, '\n');
        let revision = result.revision;
        if (!revision) {
          // Older local preview processes return only the offline build status.
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(markdown));
          revision = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        }
        return { ...result, path: result.path ?? payload.path, revision, markdown };
      } catch (cause) {
        if (cause instanceof TypeError) throw new Error('连接已中断。请用桌面快捷方式重新启动本机服务后再保存。');
        throw cause;
      } finally {
        saving = false;
      }
    }

    function pageScroll() {
      return { left: window.scrollX, top: window.scrollY };
    }

    function closeForm() {
      if (!dialog.open) return;
      const { trigger, scroll } = session;
      dialog.close();
      if (trigger?.isConnected && trigger !== document.activeElement) trigger.focus({ preventScroll: true });
      window.scrollTo(scroll.left, scroll.top);
    }

    function finishSave(result, hash, { message = '已保存到 Markdown，并更新离线版。', removal = null, navigate = false, restoreFocus } = {}) {
      const scroll = dialog.open ? session.scroll : pageScroll();
      const focused = restoreFocus ?? (dialog.open ? session.trigger : document.activeElement);
      closeForm();
      try {
        onSaved(result, { hash, navigate, replaceRoute: !!removal, scroll, focused });
      } catch (cause) {
        console.error('Saved interview could not be rendered', cause);
        showFeedback('Markdown 已保存。刷新页面可加载最新记录。', true, removal);
        return true;
      }
      const warning = !result.offlineUpdated;
      showFeedback(warning ? 'Markdown 已保存。离线版可用构建命令重新生成。' : message, warning, removal);
      return true;
    }

    async function save(record, markdown, hash, { message, undoHash, navigate, restoreFocus } = {}) {
      if (markdown === record.source) return false;
      if (!markdown.trim()) throw new Error('请保留记录标题和内容。');
      const result = await post(saveRoute, { path: record.path, revision: record.revision, markdown });
      const removal = undoHash && result.revision
        ? { path: result.path, revision: result.revision, markdown: record.source, hash: undoHash }
        : null;
      return finishSave(result, hash, { message, removal, navigate, restoreFocus });
    }

    function choiceControl(spec) {
      const field = document.createElement('fieldset');
      field.className = 'editor-choices';
      const legend = document.createElement('legend');
      legend.textContent = spec.label;
      field.append(legend);
      const empty = document.createElement('p');
      empty.className = 'editor-choice-empty';
      if (!spec.choices.length) {
        empty.textContent = '暂无面试轮次可关联。';
        field.append(empty);
        return field;
      }

      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'editor-choice-search';
      search.placeholder = '搜索公司、轮次、日期或平台';
      search.setAttribute('aria-label', '搜索面试');
      search.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
      });
      const count = document.createElement('p');
      count.className = 'count-label';
      count.setAttribute('role', 'status');
      const list = document.createElement('div');
      list.className = 'editor-choice-list';
      const selected = new Set(spec.value);
      const rows = spec.choices.map(({ value, label, context }) => {
        const row = document.createElement('label');
        row.className = 'editor-choice-row';
        const control = document.createElement('input');
        control.type = 'checkbox';
        control.name = spec.key;
        control.value = value;
        control.checked = selected.has(value);
        const content = document.createElement('span');
        const subtitle = document.createElement('span');
        subtitle.className = 'editor-choice-context';
        subtitle.textContent = context;
        content.append(label, subtitle);
        row.append(control, content);
        list.append(row);
        return { row, control, searchable: `${label} ${context}`.normalize('NFKC').toLowerCase() };
      });
      const updateCount = () => { count.textContent = `已选 ${rows.filter(({ control }) => control.checked).length} 场`; };
      empty.textContent = '没有匹配的面试场次，可换个关键词。';
      empty.hidden = true;
      search.addEventListener('input', () => {
        const words = search.value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
        for (const { row, searchable } of rows) row.hidden = !words.every((word) => searchable.includes(word));
        const matches = rows.some(({ row }) => !row.hidden);
        list.hidden = !matches;
        empty.hidden = matches;
      });
      list.addEventListener('change', updateCount);
      updateCount();
      field.append(search, count, list, empty);
      return field;
    }

    function markdownControls(control, renderPreview, view) {
      const toolbar = document.createElement('div');
      toolbar.className = 'editor-markdown-tools';
      const insert = document.createElement('button');
      insert.type = 'button';
      insert.className = 'button button-outline';
      insert.textContent = '插入 Mermaid';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'button button-quiet';
      toggle.textContent = '预览';
      const preview = document.createElement('div');
      preview.className = 'editor-markdown-preview';
      preview.id = `${control.id}-preview`;
      preview.hidden = true;
      toggle.setAttribute('aria-controls', preview.id);
      toggle.setAttribute('aria-expanded', 'false');

      insert.addEventListener('click', () => {
        const source = control.value;
        const gap = !source || source.endsWith('\n\n') ? '' : source.endsWith('\n') ? '\n' : '\n\n';
        const code = 'flowchart TD\n    start["开始"] --> next["下一步"]';
        const header = `${gap}\`\`\`mermaid\n`;
        const start = source.length + header.length;
        const text = `${header}${code}\n\`\`\`\n`;
        if (view) {
          view.dispatch({
            changes: { from: source.length, insert: text },
            selection: { anchor: start, head: start + code.length }, scrollIntoView: true,
          });
          view.focus();
        } else {
          control.setRangeText(text, source.length, source.length, 'end');
          if (!nativeFieldSizing) fitTextarea(control);
          control.focus();
          control.setSelectionRange(start, start + code.length);
          control.scrollTop = control.scrollHeight;
        }
      });

      const sourceEditor = view?.dom ?? control;
      toggle.addEventListener('click', () => {
        const showing = preview.hidden;
        preview.hidden = !showing;
        sourceEditor.hidden = showing;
        insert.hidden = showing;
        toggle.textContent = showing ? '编辑源码' : '预览';
        toggle.setAttribute('aria-expanded', String(showing));
        if (showing) preview.replaceChildren(control.value.trim() ? renderPreview(control.value) : '暂无可预览的内容。');
        else {
          preview.replaceChildren();
          if (view) view.requestMeasure();
          else if (!nativeFieldSizing) fitTextarea(control);
        }
      });
      toolbar.append(insert, toggle);
      return [toolbar, sourceEditor, preview];
    }

    function createMarkdownView(control, label, spec) {
      const { Decoration, EditorState, EditorView, StateField, keymap, placeholder,
        defaultKeymap, history, historyKeymap, indentLess, indentMore, indentUnit } = CodeMirror;

      function layoutFor(doc) {
        const paragraphs = readParagraphs(doc.toString());
        const decorations = [];
        const markers = [];
        for (const paragraph of paragraphs) {
          const styledHeadings = new Set();
          for (const { from, to, prefix, heading, depth } of paragraph.indents) {
            if (heading && !styledHeadings.has(heading.index)) {
              styledHeadings.add(heading.index);
              const line = doc.line(paragraph.from + heading.index);
              decorations.push(Decoration.mark({ attributes: {
                class: 'markdown-numbered-prefix', style: `--paragraph-offset: ${paragraphOffset(heading)}`,
              } }).range(line.from, line.from + heading.prefix.length));
            }
            const first = doc.line(paragraph.from + from);
            markers.push(Decoration.replace({}).range(first.from, first.from + prefix.length));
            const lineStyle = Decoration.line({ attributes: {
              class: 'cm-indented-paragraph', style: `--paragraph-offset: ${paragraphOffset(heading, depth)}`,
            } });
            for (let index = from; index < to; index++) {
              decorations.push(lineStyle.range(doc.line(paragraph.from + index).from));
            }
          }
        }
        return { paragraphs, markers: Decoration.set(markers, true), decorations: Decoration.set([...decorations, ...markers], true) };
      }

      const layout = StateField.define({
        create: (state) => layoutFor(state.doc),
        update: (value, transaction) => transaction.docChanged ? layoutFor(transaction.newDoc) : value,
        provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
      });
      function changeParagraphIndent(view, outdent) {
        if (view.composing) return false;
        const { doc, selection } = view.state;
        const line = doc.lineAt(selection.main.from);
        const paragraphs = view.state.field(layout).paragraphs;
        const paragraph = paragraphs.find(({ from, to }) => from <= line.number && line.number <= to)
          ?? (line.text ? undefined : paragraphs.find(({ to }) => to === line.number - 1));
        if ((!paragraph && (doc.length || outdent)) || (paragraph && doc.lineAt(selection.main.to).number > paragraph.to + 1)) {
          return outdent ? indentLess(view) : indentMore(view);
        }
        const index = paragraph ? line.number - paragraph.from : 0;
        if (paragraph?.treeRows[index]) return outdent ? indentLess(view) : indentMore(view);
        const indent = paragraph?.indents.find(({ from, to }) => from <= index && index < to);
        if (outdent && !indent) return false;
        if (paragraph?.headings.some((item) => item.index === index)) return indentMore(view);
        const heading = paragraph?.headings.findLast((item) => item.index < index);
        const start = indent?.from ?? (heading ? heading.index + 1 : index);
        const target = paragraph ? doc.line(paragraph.from + start) : line;
        const depth = outdent ? indent.depth - 1 : Math.min(99, (indent?.stored ? indent.depth : 0) + 1);
        const insert = depth ? `<!--段落缩进:${depth}-->` : '';
        const changes = view.state.changes({ from: target.from, to: target.from + (indent?.prefix.length ?? 0), insert });
        view.dispatch({ changes, selection: selection.map(changes, 1), scrollIntoView: true, userEvent: 'input.indent' });
        return true;
      }

      let escapeForTab = false;
      label.id = `${control.id}-label`;
      label.removeAttribute('for');
      const view = new EditorView({
        state: EditorState.create({
          doc: control.value,
          extensions: [
            EditorView.lineWrapping, EditorState.tabSize.of(4), indentUnit.of('\t'), layout, history(),
            EditorView.atomicRanges.of((view) => view.state.field(layout).markers),
            EditorView.editorAttributes.of({ class: 'editor-markdown-source' }),
            EditorView.contentAttributes.of({ 'aria-labelledby': label.id, 'aria-multiline': 'true', spellcheck: 'false' }),
            EditorView.updateListener.of((update) => { if (update.docChanged) control.value = update.state.doc.toString(); }),
            EditorView.domEventHandlers({
              keydown(event, view) {
                if (event.key === 'Escape' && !event.isComposing && !escapeForTab) {
                  escapeForTab = true;
                  view.setTabFocusMode(2000);
                  return true;
                }
                if (event.key !== 'Shift') escapeForTab = false;
                return false;
              },
              blur() { escapeForTab = false; },
            }),
            keymap.of([{ key: 'Tab', run: (view) => changeParagraphIndent(view, false), shift: (view) => changeParagraphIndent(view, true) },
              ...historyKeymap, ...defaultKeymap]),
            spec.placeholder ? placeholder(spec.placeholder) : [],
          ],
        }),
      });
      control.hidden = true;
      control.required = false;
      label.addEventListener('click', () => view.focus());
      markdownViews.push({ view, control, spec });
      return view;
    }

    function customColorChoices({ key, value, options }) {
      const fieldset = document.createElement('fieldset');
      fieldset.className = 'editor-status-colors';
      const legend = document.createElement('legend');
      legend.textContent = '标签颜色';
      const choices = document.createElement('div');
      choices.className = 'editor-status-color-options';
      for (const [color, name, tone] of options) {
        const row = document.createElement('label');
        const radio = document.createElement('input');
        const swatch = document.createElement('span');
        radio.type = 'radio';
        radio.name = key;
        radio.value = color;
        radio.checked = color === value;
        swatch.className = `pill tone-${tone}`;
        swatch.textContent = name;
        row.append(radio, swatch);
        choices.append(row);
      }
      fieldset.append(legend, choices);
      return fieldset;
    }

    function addCustomOption(field, select, spec) {
      const startingCustom = select.selectedIndex === -1 || Boolean(spec.customColors?.value);
      const option = new Option(spec.customOptionLabel ?? '自定义…');
      select.add(option);
      option.selected = startingCustom;

      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `${select.id}-custom`;
      input.name = spec.key;
      input.required = true;
      input.pattern = '.*\\S.*';
      input.value = startingCustom ? spec.value : '';
      label.htmlFor = input.id;
      label.textContent = spec.customLabel;

      const colors = spec.customColors && customColorChoices(spec.customColors);
      function syncCustomOption() {
        select.name = option.selected ? '' : spec.key;
        label.hidden = input.hidden = input.disabled = !option.selected;
        if (colors) colors.hidden = colors.disabled = !option.selected;
      }

      field.append(label, input);
      if (colors) field.append(colors);
      select.addEventListener('change', syncCustomOption);
      syncCustomOption();
    }

    function fieldControl(spec, index) {
      if (spec.choices) return choiceControl(spec);
      const field = document.createElement('div');
      field.className = `editor-field${spec.wide || spec.multiline ? ' is-wide' : ''}`;
      const label = document.createElement('label');
      label.textContent = spec.label;
      const control = document.createElement(spec.multiline ? 'textarea' : spec.options ? 'select' : 'input');
      control.id = `editor-control-${index}`;
      label.htmlFor = control.id;
      control.name = spec.key;
      control.required = !!spec.required;
      if (spec.multiline) {
        control.rows = spec.rows || 9;
        control.className = 'editor-markdown';
        control.spellcheck = false;
      } else if (spec.options) {
        for (const [value, text] of spec.options) control.add(new Option(text, value));
      } else {
        control.type = 'text';
        if (spec.pattern) control.pattern = spec.pattern;
        if (spec.inputMode) control.inputMode = spec.inputMode;
      }
      if (spec.placeholder) control.placeholder = spec.placeholder;
      control.value = spec.value ?? '';
      const view = spec.multiline && CodeMirror ? createMarkdownView(control, label, spec) : null;
      field.append(label);
      if (view) field.append(control);
      field.append(...(spec.preview ? markdownControls(control, spec.preview, view) : [view?.dom ?? control]));
      if (spec.customLabel) addCustomOption(field, control, spec);
      if (spec.suggestions) {
        const suggestions = document.createElement('datalist');
        suggestions.id = `editor-suggestions-${index}`;
        suggestions.append(...spec.suggestions.map((value) => new Option('', value)));
        control.setAttribute('list', suggestions.id);
        field.append(suggestions);
      }
      return field;
    }

    function fitTextarea(control) {
      if (control.style.height) return;
      control.style.setProperty('--editor-textarea-height', '0px');
      const border = control.offsetHeight - control.clientHeight;
      control.style.setProperty('--editor-textarea-height', `${control.scrollHeight + border}px`);
    }

    function fitTextareas() {
      if (dialog.open) fields.querySelectorAll('textarea:not([hidden])').forEach(fitTextarea);
    }

    function destroyMarkdownViews() {
      for (const { view } of markdownViews) view.destroy();
      markdownViews.length = 0;
    }

    if (!nativeFieldSizing) {
      fields.addEventListener('input', (event) => {
        if (event.target.matches('textarea')) fitTextarea(event.target);
      });
      window.addEventListener('resize', fitTextareas);
    }

    function setupEventFields(offerFields) {
      const switcher = document.getElementById('event-type-template').content.firstElementChild.cloneNode(true);
      const round = document.createElement('fieldset');
      const offer = document.createElement('fieldset');
      round.className = offer.className = 'editor-event-fields';
      round.append(...Array.from(fields.children));
      offer.append(...offerFields.map((spec, index) => fieldControl(spec, `offer-${index}`)));
      fields.replaceChildren(switcher, round, offer);
      function switchEvent() {
        const isOffer = switcher.querySelector('input:checked').value === 'offer';
        round.hidden = round.disabled = isOffer;
        offer.hidden = offer.disabled = !isOffer;
        document.getElementById('editor-title').textContent = isOffer ? '添加 Offer 事件' : '添加面试轮次';
        help.hidden = isOffer || !help.textContent;
        error.hidden = true;
        fields.scrollTop = 0;
        if (!nativeFieldSizing && dialog.open) fitTextareas();
      }
      switcher.addEventListener('change', switchEvent);
      switchEvent();
    }

    function openForm(title, specs, commit, { description = '', action = '保存到 Markdown', danger = false, offerFields } = {}) {
      if (!enabled || saving) return;
      destroyMarkdownViews();
      session = {
        commit, action, choiceKeys: specs.filter((spec) => spec.choices).map((spec) => spec.key),
        trigger: document.activeElement, scroll: pageScroll(),
      };
      document.getElementById('editor-title').textContent = title;
      const keyboardHelp = CodeMirror && specs.some((spec) => spec.multiline)
        ? 'Tab 缩进段落，Shift+Tab 减少缩进。按 Esc 后再按 Tab 切换字段。' : '';
      help.textContent = [description, keyboardHelp].filter(Boolean).join(' ');
      help.hidden = !help.textContent;
      fields.replaceChildren(...specs.map(fieldControl));
      if (offerFields) setupEventFields(offerFields);
      saveButton.textContent = action;
      saveButton.classList.toggle('button-danger', danger);
      error.hidden = true;
      dialog.showModal();
      if (!nativeFieldSizing) fitTextareas();
      fields.scrollTop = 0;
      if (!specs.length) cancel.focus({ preventScroll: true });
      window.scrollTo(session.scroll.left, session.scroll.top);
    }

    function open(record, title, specs, update, hash, options) {
      openForm(title, specs, (values) => save(record, update(values), typeof hash === 'function' ? hash(values) : hash, options), options);
    }

    function openCreate(specs, makeRecord, route, { title = '新建面试记录', message = '已新建面试记录。' } = {}) {
      openForm(title, specs, async (values) => {
        const result = await post(`${saveRoute}/create`, makeRecord(values));
        return finishSave(result, route(result), { message, navigate: true });
      }, { action: '创建并保存' });
    }

    function openKnowledgeCategoryRename(specs, description, makeRequest, trigger) {
      openForm('重命名分类', specs, async (values) => {
        const request = makeRequest(values);
        if (!request) return false;
        const result = await post(`${saveRoute}/knowledge/rename-category`, request);
        return finishSave(result, '', {
          message: `已将 ${result.notes.length} 个知识点的分类更新为「${result.category}」。`,
          restoreFocus: trigger,
        });
      }, { description, action: '重命名并保存' });
    }

    function confirm(record, title, description, update, hash, options) {
      openForm(title, [], () => save(record, update(), hash, options), {
        description, action: options.action, danger: options.danger,
      });
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!session || saving) return;
      const submitted = session;
      const requiredEditor = markdownViews.find(({ control, spec }) => spec.required && !control.value);
      if (requiredEditor) {
        error.textContent = `请填写${requiredEditor.spec.label}。`;
        error.hidden = false;
        requiredEditor.view.focus();
        return;
      }
      const formData = new FormData(form);
      const values = Object.fromEntries(formData);
      for (const key of submitted.choiceKeys) values[key] = formData.getAll(key);
      error.hidden = true;
      saveButton.disabled = cancel.disabled = true;
      saveButton.textContent = '保存中…';
      try {
        if (!(await submitted.commit(values)) && session === submitted) closeForm();
      } catch (cause) {
        if (session === submitted) {
          error.textContent = cause.message;
          error.hidden = false;
        }
      } finally {
        saveButton.disabled = cancel.disabled = false;
        if (session === submitted) saveButton.textContent = submitted.action;
      }
    });
    undoButton.addEventListener('click', async () => {
      if (!lastRemoval || saving) return;
      const { hash, ...record } = lastRemoval;
      undoButton.disabled = true;
      try {
        const result = await post(saveRoute, record);
        finishSave(result, hash, { message: '已撤销本次移除。', navigate: true });
      } catch (cause) {
        showFeedback(cause.message, true, lastRemoval);
      } finally {
        undoButton.disabled = false;
      }
    });
    cancel.addEventListener('click', closeForm);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (!saving) closeForm();
    });
    dialog.addEventListener('close', () => {
      if (!dialog.open) destroyMarkdownViews();
    });

    function clearStoredFields() {
      closeForm();
      destroyMarkdownViews();
      fields.replaceChildren();
      session = null;
      lastRemoval = null;
      feedback.hidden = true;
    }

    return { enabled, open, openCreate, openKnowledgeCategoryRename, confirm, save, showFeedback, clearStoredFields };
  };
})();
