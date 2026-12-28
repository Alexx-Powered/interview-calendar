(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const md = window.markdownit({ html: false, breaks: true }).disable('image');
  const numberedPrefix = /^\d{1,9}、[ \t]*/;
  const paragraphIndentMarker = /^<!--段落缩进:([1-9]\d?)-->/;
  const treeBranch = /^[ \t│┃|]*(?:[├└╰][─-]+|[┣┗]━+|[+|`\\]--)/;
  const treeGuide = /^[ \t]*[│┃|][ \t│┃|]*$/;

  // Read tree lines before Markdown's inline parser discards whitespace after a newline.
  function renderParagraphText(source, env) {
    const lines = source.split('\n');
    const html = [];
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!treeBranch.test(lines[i])) continue;
      const from = i > start && /[\\/]\s*$/.test(lines[i - 1]) ? i - 1 : i;
      if (from > start) html.push(md.renderInline(lines.slice(start, from).join('\n'), env));
      while (i + 1 < lines.length && (treeBranch.test(lines[i + 1]) || treeGuide.test(lines[i + 1]))) i++;
      const tree = lines.slice(from, i + 1).join('\n');
      html.push(`<pre class="markdown-tree">${md.utils.escapeHtml(tree)}</pre>`);
      start = i + 1;
    }
    if (start < lines.length) html.push(md.renderInline(lines.slice(start).join('\n'), env));
    return html.join('');
  }

  function paragraphLayout(lines) {
    const headings = [];
    const indents = [];
    const treeRows = [];
    let heading;
    let current;
    for (const [index, line] of lines.entries()) {
      treeRows[index] = treeBranch.test(line) || (index > 0 && treeRows[index - 1] && treeGuide.test(line));
      const prefix = numberedPrefix.exec(line)?.[0];
      if (prefix) {
        heading = { index, prefix };
        headings.push(heading);
        current = null;
        continue;
      }
      const marker = paragraphIndentMarker.exec(line);
      const legacy = heading?.index === index - 1 && !treeRows[index] && /^(?:\t+| {2,})(?=\S)/.exec(line)?.[0];
      if (marker || legacy) {
        current = {
          from: index, to: index + 1, heading, prefix: marker?.[0] ?? legacy,
          depth: marker ? Number(marker[1]) : 1, stored: Boolean(marker),
        };
        indents.push(current);
      } else if (current) {
        current.to = index + 1;
      }
    }
    return { lines, headings, indents, treeRows };
  }

  function paragraphOffset(heading, depth = 1) {
    if (!heading) return `${depth * 1.5}em`;
    const columns = heading.prefix.length - 1;
    return `calc(${columns}ch + ${1 + (depth - 1) * 1.5}em)`;
  }

  md.core.ruler.after('block', 'interview_paragraphs', (state) => {
    for (let index = state.tokens.length - 3; index >= 0; index--) {
      const [open, inline] = state.tokens.slice(index, index + 2);
      if (open.type !== 'paragraph_open' || inline.type !== 'inline') continue;
      const layout = paragraphLayout(inline.content.split('\n'));
      if (!layout.indents.length && !layout.treeRows.some(Boolean)) continue;
      const token = new state.Token('interview_paragraph', 'div', 0);
      token.block = true;
      token.level = open.level;
      token.map = open.map;
      token.meta = layout;
      state.tokens.splice(index, 3, token);
    }
  });
  md.renderer.rules.interview_paragraph = (tokens, index, options, env) => {
    const { lines, indents } = tokens[index].meta;
    const headings = new Map(indents.filter(({ heading }) => heading).map(({ heading }) => [heading.index, heading]));
    const answers = new Map(indents.map((indent) => [indent.from, indent]));
    const render = (source) => renderParagraphText(source, env);
    const html = [];
    for (let start = 0; start < lines.length;) {
      const heading = headings.get(start);
      const answer = answers.get(start);
      if (heading) {
        const marker = md.utils.escapeHtml(heading.prefix);
        html.push(`<div class="markdown-numbered-line"><span class="markdown-numbered-prefix" style="--paragraph-offset: ${paragraphOffset(heading)}">${marker}</span><div>${render(lines[start].slice(heading.prefix.length))}</div></div>`);
        start++;
      } else if (answer) {
        const text = [lines[start].slice(answer.prefix.length), ...lines.slice(start + 1, answer.to)].join('\n');
        html.push(`<div class="markdown-indented-paragraph" style="--paragraph-offset: ${paragraphOffset(answer.heading, answer.depth)}">${render(text)}</div>`);
        start = answer.to;
      } else {
        let end = start + 1;
        while (end < lines.length && !headings.has(end) && !answers.has(end)) end++;
        html.push(`<div>${render(lines.slice(start, end).join('\n'))}</div>`);
        start = end;
      }
    }
    return `<div class="markdown-paragraph-group">${html.join('\n')}</div>\n`;
  };

  function editorParagraphLayout(source) {
    const tokens = [];
    md.block.parse(source, md, {}, tokens);
    const lines = source.split('\n');
    const paragraphs = [];
    for (const token of tokens) {
      if (token.type !== 'paragraph_open' || token.level !== 0) continue;
      const [from, to] = token.map;
      paragraphs.push({ from: from + 1, to, ...paragraphLayout(lines.slice(from, to)) });
    }
    return paragraphs;
  }
  md.renderer.rules.table_open = () => '<div class="table-scroll" role="region" aria-label="表格" tabindex="0"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';
  const renderFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    if (!/^mermaid(?:\s|$)/i.test(token.info.trim())) return renderFence(tokens, index, options, env, renderer);
    return '<figure class="mermaid-figure">' +
      '<div class="mermaid-canvas"><p class="mermaid-state">正在绘制 Mermaid 图…</p></div>' +
      '<details class="mermaid-source"><summary>查看 Mermaid 源码</summary>' +
      `<pre><code>${md.utils.escapeHtml(token.content)}</code></pre></details></figure>\n`;
  };
  let mermaidReady;
  let mermaidTheme;
  let diagramNumber = 0;
  const renderedMermaid = new Map();

  const themeSwitch = byId('theme-switch');
  const root = document.documentElement;
  let themeTimer;

  function selectTheme(theme) {
    themeSwitch.querySelector(`input[value="${theme}"]`).checked = true;
    if (root.dataset.theme === theme) return;
    clearTimeout(themeTimer);
    root.classList.add('theme-changing');
    root.dataset.theme = theme;
    themeTimer = setTimeout(() => root.classList.remove('theme-changing'), 360);
    renderedMermaid.clear();
    for (const figure of document.querySelectorAll('.mermaid-figure')) {
      renderMermaid(figure, figure.querySelector('.mermaid-source code').textContent);
    }
  }

  selectTheme(root.dataset.theme);
  themeSwitch.addEventListener('change', (event) => {
    const theme = event.target.value;
    selectTheme(theme);
    try { localStorage.setItem('interviews.theme', theme); } catch {}
  });
  window.addEventListener('storage', (event) => {
    if (event.key === 'interviews.theme') selectTheme(event.newValue === 'brick' ? 'brick' : 'plum');
  });

  const recordFields = new Set(['公司', '岗位', '状态', '状态颜色', '归档']);
  const recordSectionTitles = new Set(['招聘信息', 'Offer 事件', '工作内容', '个人评价', '复盘', '关键总结']);
  const offerFields = new Set(['下发时间', 'Offer 状态']);
  const roundHeading = /^第\s*(\d+)\s*轮\s*(?:[·、.．:：—–-]\s*)?(.*)$/;
  const recruitmentDetails = ['预设薪资', '约定薪资', '地点', '学历要求', '专业要求'];
  const recruitmentFields = new Set([...recruitmentDetails, '技术栈']);
  const recruitmentAliases = new Map([
    ['要求技术栈', '技术栈'], ['要求学历', '学历要求'], ['要求专业', '专业要求'], ['工作地点', '地点'],
  ]);
  const roundFields = new Set(['约面时间', '计划面试时间', '面试时间', '平台', '时长', '结果', '结果颜色', '代码考察', '轮次标识']);
  const roundAliases = new Map([['实际面试时间', '面试时间'], ['面试平台', '平台'], ['面试时长', '时长']]);
  const questionFields = new Set(['作答', '题目标识']);
  const interviewerQuoteTitle = '面试官原话';
  const answerKinds = {
    answered: { label: '已答出', tone: 'good', values: ['答上来了', '答上来', '已答出', '答出'] },
    partial: { label: '部分答出', tone: 'wait', values: ['部分答上来', '部分答出', '答了一部分'] },
    missed: { label: '未答出', tone: 'miss', values: ['没答上来', '未答出', '没答出来', '未回答'] },
    unrecorded: { label: '待记录', tone: 'neutral', values: ['待记录'] },
  };
  const upcomingResults = new Set(['待面试', '已约面', '待开始', '已改期']);
  const canceledResults = new Set(['已取消', '取消']);
  const offerStates = new Map([['已下', 'issued'], ['接收', 'accepted'], ['拒绝', 'declined']]);
  const heldResults = new Set(['已面试', '已通过', '通过', '未通过', '待反馈', '已结束', '已完成']);
  const automaticStatus = '自动跟随轮次';
  const automaticStatuses = new Set(['', automaticStatus, '未标记', '已面试']);
  const preInterviewStatuses = new Set(['待投递', '已投递', '待约面', ...upcomingResults]);
  const recordStatuses = [automaticStatus, '待投递', '已投递', '待约面', '待面试', '待反馈', '进入下一轮', '已通过', '未通过', '已婉拒', '已结束'];
  const roundResults = ['待面试', '已改期', '已取消', '已面试', '待反馈', '已通过', '未通过'];
  const statusTones = new Map([
    ['石墨灰', 'graphite'], ['梅紫', 'good'], ['砖红', 'brick'], ['赭金', 'wait'], ['莓红', 'berry'],
  ]);
  const statusColorChoices = [['', '默认', 'neutral'], ...Array.from(statusTones, ([name, tone]) => [name, name, tone])];
  const datePattern = /^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)(?:[ T](\d{1,2}:\d{2})(?!\d))?/;

  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = content;
    return element;
  }

  async function loadMermaid() {
    const bundle = byId('interviews-mermaid-runtime');
    if (!bundle) throw new Error('Mermaid runtime is missing');
    const bytes = Uint8Array.from(atob(bundle.textContent), (character) => character.charCodeAt(0));
    const source = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const script = node('script');
    script.textContent = await new Response(source).text();
    document.head.append(script);
    script.remove();

    const mermaid = window.mermaid;
    if (!mermaid?.render) throw new Error('Mermaid runtime did not load');
    return mermaid;
  }

  function configureMermaid(mermaid) {
    const style = getComputedStyle(document.documentElement);
    const themeValue = (name) => style.getPropertyValue(`--${name}`).trim();
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true,
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels', 'themeCSS'],
      theme: 'base', look: 'classic', layout: 'dagre', fontFamily: themeValue('font'),
      themeVariables: {
        primaryColor: themeValue('accent-soft'), primaryTextColor: themeValue('ink'), primaryBorderColor: themeValue('accent-edge'),
        secondaryColor: themeValue('ochre-soft'), tertiaryColor: themeValue('plum-soft'), lineColor: themeValue('accent'),
      },
    });
    mermaidTheme = root.dataset.theme;
  }

  async function renderMermaid(figure, code) {
    if (!figure.isConnected) return;
    const theme = root.dataset.theme;
    const canvas = figure.querySelector('.mermaid-canvas');
    const source = figure.querySelector('.mermaid-source');
    let engine;
    let message;
    try {
      engine = await (mermaidReady ??= loadMermaid());
      if (!figure.isConnected || root.dataset.theme !== theme) return;
      if (mermaidTheme !== theme) configureMermaid(engine);
      const staging = node('div', 'mermaid-staging');
      staging.setAttribute('aria-hidden', 'true');
      document.body.append(staging);
      try {
        const { svg } = await engine.render(`interview-diagram-${++diagramNumber}`, code, staging);
        if (!figure.isConnected || root.dataset.theme !== theme) return;
        const graphic = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
        const image = node('img', 'mermaid-image');
        const [width, height] = (graphic.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).slice(2, 4).map(Number);
        if (width > 0 && height > 0) {
          image.width = Math.ceil(width);
          image.height = Math.ceil(height);
        }
        image.alt = graphic.querySelector('desc')?.textContent || graphic.querySelector('title')?.textContent || 'Mermaid 图';
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        renderedMermaid.set(code, image.cloneNode());
        if (renderedMermaid.size > 24) renderedMermaid.delete(renderedMermaid.keys().next().value);
        canvas.replaceChildren(image);
      } finally {
        staging.remove();
      }
    } catch {
      message = engine ? '这段 Mermaid 无法绘制，请检查下方源码的语法和图类型。' : 'Mermaid 渲染器加载失败。下方显示图的源码。';
    }
    if (message && figure.isConnected && root.dataset.theme === theme) {
      canvas.replaceChildren(node('p', 'mermaid-state mermaid-error', message));
      source.open = true;
    }
  }

  function markdown(source, env, className = '') {
    const element = node('div', `markdown ${className}`.trim());
    element.innerHTML = md.render(source, env);
    for (const figure of element.querySelectorAll('.mermaid-figure')) {
      const code = figure.querySelector('.mermaid-source code').textContent;
      const cached = renderedMermaid.get(code);
      if (cached) figure.querySelector('.mermaid-canvas').replaceChildren(cached.cloneNode());
      else queueMicrotask(() => renderMermaid(figure, code));
    }
    return element;
  }

  function plainInline(source) {
    return md.parseInline(source, {})[0].children.map((token) => token.content).join('').trim();
  }

  function markdownHeadings(source, env) {
    const tokens = md.parse(source, env);
    return tokens.flatMap((token, index) => token.type === 'heading_open' && token.level === 0 && token.map
      ? [{ level: Number(token.tag[1]), title: tokens[index + 1].content.trim(), start: token.map[0], end: token.map[1] }]
      : []);
  }

  function sections(headings, level, start, end) {
    const matches = headings.filter((heading) => heading.level === level && heading.start >= start && heading.start < end);
    return matches.map((heading, index) => ({ ...heading, limit: matches[index + 1]?.start ?? end }));
  }

  function content(lines, start, end) {
    return withoutOuterBlankLines(lines.slice(start, end).join('\n'));
  }

  function withoutOuterBlankLines(source) {
    return source.trim() ? source.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '') : '';
  }

  function readFields(lines, start, end, allowed, aliases) {
    const fields = {};
    const keysByLine = new Map();
    let cursor = start;
    for (; cursor < end; cursor++) {
      const line = lines[cursor].trim();
      if (!line) continue;
      const coding = /^[-+*]\s+\[([ xX])\]\s+代码考察$/.exec(line);
      const field = /^(?:[-+*]\s+)?([^:：]+?)\s*[:：]\s*(.*)$/.exec(line);
      const key = coding ? '代码考察' : (aliases?.get(field?.[1]) || field?.[1]);
      if (!allowed.has(key) || (key === '代码考察' && !coding)) break;
      fields[key] = coding ? /x/i.test(coding[1]) : field[2].trim();
      keysByLine.set(cursor, key);
    }
    return { fields, keysByLine, start, cursor, limit: end, body: content(lines, cursor, end) };
  }

  function minutes(value = '') {
    const amount = value.trim();
    const simple = /^(\d+(?:\.\d+)?)\s*(?:分钟|min(?:s)?|m|分)?$/i.exec(amount);
    if (simple) return Number(simple[1]);
    const hours = /^(\d+(?:\.\d+)?)\s*(?:小时|h)(?:\s*(\d+)\s*(?:分钟|min|m|分))?$/i.exec(amount);
    return hours ? Number(hours[1]) * 60 + Number(hours[2] || 0) : null;
  }

  function taskSources(continuation) {
    const match = /^<!-- (关联面试题?): (.+) -->$/.exec(continuation[0] ?? '');
    if (!match) return [];
    try {
      const sources = JSON.parse(match[2]);
      if (Array.isArray(sources) && sources.every((source) => source &&
          typeof source.path === 'string' && typeof source.id === 'string' && typeof source.label === 'string')) {
        continuation.shift();
        return sources.map(({ path, id, label, kind }) => (
          match[1] === '关联面试题' || kind === 'question' ? { path, id, label, kind: 'question' } : { path, id, label }
        ));
      }
    } catch {
      // An invalid marker remains visible in the answer so that editing cannot discard it.
    }
    return [];
  }

  function readTasks(source, lineOffset) {
    const lines = source.split('\n');
    const tasks = [];
    const usedLines = new Set();
    for (const token of md.parse(source, {})) {
      if (token.type !== 'list_item_open' || token.level !== 1 || !token.map) continue;
      const [start, end] = token.map;
      const item = /^( {0,3}(?:[-*+]|\d+[.)])[ \t]+)(?:\[([ xX])\](?:\s+|$))?(.*)$/.exec(lines[start]);
      if (!item) continue;
      const indent = new RegExp(`^ {1,${item[1].length}}`);
      let last = end;
      while (last > start + 1 && !lines[last - 1].trim()) last--;
      const continuation = lines.slice(start + 1, last).map((line) => line.replace(indent, ''));
      const sources = taskSources(continuation);
      const question = item[3].trim();
      const answer = withoutOuterBlankLines(continuation.join('\n'));
      if (question || answer || sources.length) tasks.push({
        question, answer, sources, done: /x/i.test(item[2] || ''), start: lineOffset + start, end: lineOffset + last,
        prefix: item[1], firstLine: item[3],
      });
      for (let line = start; line < end; line++) usedLines.add(line);
    }
    return { tasks, taskNote: lines.filter((_, index) => !usedLines.has(index)).join('\n').trim() };
  }

  function interviewerQuoteText(source) {
    if (!source) return '';
    const lines = source.split('\n');
    const [first] = md.parse(source, {});
    if (first?.type !== 'blockquote_open' || first.map[1] !== lines.length) return source;
    return withoutOuterBlankLines(lines.map((line) => line.replace(/^ {0,3}>[ \t]?/, '')).join('\n'));
  }

  function readQuestion(lines, headings, part, roundNumber, anchor) {
    const metadata = readFields(lines, part.end, part.limit, questionFields);
    const { fields } = metadata;
    const answer = Object.keys(answerKinds).find((key) => answerKinds[key].values.includes(fields.作答)) || 'unrecorded';
    const prefix = /^\d+\s*[.．、)]\s*/.exec(part.title)?.[0] || '';
    const title = part.title.slice(prefix.length);
    const referenceId = fields.题目标识 || `legacy:${JSON.stringify([roundNumber, prefix.trim(), title])}`;
    const notes = sections(headings, 4, metadata.cursor, part.limit);
    const replyPart = notes.find((note) => note.title === '现场回答');
    const reviewPart = notes.find((note) => note.title === '复盘' || note.title === '题目复盘');
    const intro = content(lines, metadata.cursor, notes[0]?.start ?? part.limit);
    const reply = replyPart ? content(lines, replyPart.end, replyPart.limit) : intro;
    const review = reviewPart ? content(lines, reviewPart.end, reviewPart.limit) : '';
    const noteSource = (note) => content(lines, note.start, note.limit);
    const quoteParts = notes.filter((note) => note.title === interviewerQuoteTitle);
    const quotes = quoteParts.map((note) => {
      const source = content(lines, note.end, note.limit);
      return { source, text: interviewerQuoteText(source) };
    }).filter(({ text }) => text);
    const quote = quotes.map(({ text }) => text).join('\n\n');
    const quoteMarkdown = quotes.map(({ source }) => source).join('\n\n');
    const remaining = notes.filter((note) => note.title !== interviewerQuoteTitle);
    const otherNotes = remaining.filter((note) => note !== replyPart && note !== reviewPart).map(noteSource);
    if (replyPart && intro) otherNotes.unshift(intro);
    const body = quoteParts.length
      ? [quote && `#### ${interviewerQuoteTitle}\n\n${quoteMarkdown}`, intro, ...remaining.map(noteSource)].filter(Boolean).join('\n\n')
      : metadata.body;
    return {
      title, prefix, part, metadata, text: plainInline(title), answer, body, quote, quoteMarkdown, reply, review, referenceId, anchor,
      otherNotes: otherNotes.join('\n\n'),
    };
  }

  function legacyOfferState(value = '') {
    if (/^已[下获]\s*offer$/i.test(value)) return '已下';
    if (/^已拒(?:绝)?\s*offer$/i.test(value)) return '拒绝';
    if (/^已接[受收]\s*offer$/i.test(value)) return '接收';
    return '';
  }

  function offerLines(issuedAt, status) {
    return ['## Offer 事件', '', `- 下发时间：${issuedAt}`, `- Offer 状态：${status}`];
  }

  function readRound(lines, headings, part, match, index) {
    const questionParts = sections(headings, 3, part.end, part.limit);
    const metadata = readFields(lines, part.end, questionParts[0]?.start ?? part.limit, roundFields, roundAliases);
    const { fields, body } = metadata;
    const questions = questionParts.map((question, questionIndex) =>
      readQuestion(lines, headings, question, match[1], `question-${index + 1}-${questionIndex + 1}`));
    const result = fields.结果 || '';
    const pending = upcomingResults.has(result);
    const canceled = canceledResults.has(result);
    const interviewAt = fields.面试时间 || '';
    const plannedAt = fields.计划面试时间 || '';
    const durationText = fields.时长 || '';
    const duration = minutes(durationText);
    const hasAnswers = questions.some((question) => question.answer !== 'unrecorded');
    const held = !canceled && Boolean(interviewAt || heldResults.has(result) || (!pending && (duration !== null || hasAnswers)));
    return {
      number: match[1], name: match[2].trim() || '面试', anchor: `round-${index + 1}`,
      referenceId: fields.轮次标识 || `legacy-round:${match[1]}`,
      invitedAt: fields.约面时间 || '', plannedAt, interviewAt, platform: fields.平台 || '',
      durationText, duration, result, resultColor: result ? presetColor(fields.结果颜色) : '',
      held, canceled, notes: body, questions, part, metadata,
      coding: fields.代码考察 ?? null,
    };
  }

  function roundProgress(round) {
    if (round.held && (!round.result || upcomingResults.has(round.result))) return '已面试';
    if (round.result) return round.result;
    if (round.plannedAt) return '待面试';
    if (round.invitedAt) return '已约面';
    return '';
  }

  function presetColor(value) {
    return statusTones.has(value) ? value : '';
  }

  function recordStatus(fields, rounds) {
    const saved = fields.状态 || '';
    const automatic = automaticStatuses.has(saved);
    const savedColor = presetColor(fields.状态颜色);
    if (!automatic && !preInterviewStatuses.has(saved)) return { status: saved, statusColor: savedColor };
    let latestNumber = -1;
    let status = automatic && saved !== '已面试' ? '未标记' : saved;
    let statusColor = saved && saved !== automaticStatus ? savedColor : '';
    for (const round of rounds) {
      const progress = roundProgress(round);
      const number = Number(round.number);
      if (progress && number >= latestNumber) {
        latestNumber = number;
        status = progress;
        statusColor = progress === round.result ? round.resultColor : '';
      }
    }
    return { status, statusColor };
  }

  function readRecord(entry) {
    const { markdown: source, name, path, revision } = entry;
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const env = {};
    const headings = markdownHeadings(lines.join('\n'), env);
    const parts = sections(headings.filter(({ title }) => recordSectionTitles.has(title) || roundHeading.test(title)),
      2, 0, lines.length);
    const end = parts[0]?.start ?? lines.length;
    const title = headings.find((heading) => heading.level === 1 && heading.start < end);
    const metadata = readFields(lines, title?.end ?? 0, end, recordFields);
    const recruitmentPart = parts.find((part) => part.title === '招聘信息');
    const recruitment = readFields(lines, recruitmentPart?.end ?? end, recruitmentPart?.limit ?? end, recruitmentFields, recruitmentAliases);
    const { fields } = metadata;
    const [companyName, ...otherTitle] = (title ? plainInline(title.title) : name).split(/\s*[·｜|]\s*/);
    const company = fields.公司 || companyName || name;
    const role = fields.岗位 || otherTitle.join(' · ');
    const archived = fields.归档 === '是';

    const rounds = [];
    const offers = [];
    const noteParts = {};
    for (const part of parts) {
      const match = roundHeading.exec(part.title);
      if (match) {
        rounds.push(readRound(lines, headings, part, match, rounds.length));
      } else if (part.title === 'Offer 事件') {
        const metadata = readFields(lines, part.end, part.limit, offerFields);
        const status = metadata.fields['Offer 状态'];
        offers.push({
          part, metadata, anchor: `offer-${offers.length + 1}`, issuedAt: metadata.fields.下发时间 || '',
          status: offerStates.has(status) ? status : '已下',
        });
      } else if (part.title === '工作内容') {
        noteParts.workContent = part;
      } else if (part.title === '个人评价') {
        noteParts.personalReview = part;
      } else if (part.title === '复盘') {
        const reviewParts = sections(headings, 3, part.end, part.limit);
        noteParts.review = part;
        noteParts.tasks = reviewParts.findLast((review) => review.title === '查漏补缺');
      } else if (part.title === '关键总结') {
        noteParts.keyNotes = part;
      }
    }

    // 兼容旧 Markdown。旧版只记录了结果，不能用面试时间推算下发时间。
    const previousOffer = legacyOfferState(fields.状态);
    const legacyRounds = rounds.filter((round) => legacyOfferState(round.result));
    if (previousOffer || legacyRounds.length) {
      const changes = legacyRounds.map((round) => metadataEdit({ lines }, round.metadata, { 结果: '已通过', 结果颜色: '' }));
      if (previousOffer) changes.push(metadataEdit({ lines }, metadata, { 状态: '已通过', 状态颜色: '' }));
      if (!offers.length) {
        const at = rounds.at(-1)?.part.limit ?? recruitmentPart?.limit ?? end;
        const status = previousOffer || legacyOfferState(legacyRounds.at(-1).result);
        changes.push({ start: at, end: at, lines: ['', ...offerLines('', status), ''] });
      }
      return readRecord({ ...entry, markdown: applySourceEdits({ lines }, ...changes) });
    }

    const workPart = noteParts.workContent;
    const workContent = workPart ? content(lines, workPart.end, workPart.limit) : '';
    const personalPart = noteParts.personalReview;
    const personalReview = personalPart ? content(lines, personalPart.end, personalPart.limit) : '';
    const taskPart = noteParts.tasks;
    const taskSource = taskPart ? lines.slice(taskPart.end, taskPart.limit).join('\n') : '';
    const { tasks, taskNote } = readTasks(taskSource, taskPart?.end ?? 0);
    const { status, statusColor } = recordStatus(fields, rounds);
    const latest = rounds.filter((round) => round.held).map((round) => round.interviewAt).filter(Boolean).sort(compareDates).at(-1) || '';
    const next = rounds.filter((round) => !round.held && !round.canceled)
      .map((round) => round.plannedAt).filter(Boolean).sort(compareDates)[0] || '';
    const schedule = latestRoundSchedule(rounds);
    const label = [company, role].filter(Boolean).join(' · ');
    return {
      source: lines.join('\n'), lines, path, revision, title, metadata, noteParts, recruitment, recruitmentPart,
      company, role, status, statusColor, archived, label, rounds, offers, workContent, personalReview, taskSource, tasks, taskNote,
      latest, next, schedule, env,
    };
  }

  function applySourceEdits(record, ...edits) {
    const lines = [...record.lines];
    for (const edit of edits.sort((left, right) => right.start - left.start || right.end - left.end)) {
      lines.splice(edit.start, edit.end - edit.start, ...edit.lines);
    }
    return lines.join('\n');
  }

  function headingEdit(part, text) {
    return { start: part?.start ?? 0, end: part?.end ?? 0, lines: [text] };
  }

  function bodyLines(source) {
    const text = withoutOuterBlankLines(source);
    return text ? [...text.split('\n'), ''] : [];
  }

  function metadataLine(key, value) {
    if (key === '代码考察' && typeof value === 'boolean') return `- [${value ? 'x' : ' '}] 代码考察`;
    const text = String(value ?? '').trim();
    return text ? `- ${key}：${text}` : '';
  }

  function metadataLines(values) {
    return Object.entries(values).map(([key, value]) => metadataLine(key, value)).filter(Boolean);
  }

  function metadataEdit(record, metadata, values, body) {
    const changes = new Map();
    for (const [key, value] of Object.entries(values)) {
      const cleaned = typeof value === 'boolean' ? value : value.trim();
      if (cleaned !== (metadata.fields[key] ?? '')) changes.set(key, cleaned);
    }
    const next = [];
    const written = new Set();
    function put(key, value) {
      const line = metadataLine(key, value);
      if (line) next.push(line);
      written.add(key);
    }
    for (const [line, key] of metadata.keysByLine) {
      if (!changes.has(key)) next.push(record.lines[line]);
      else if (!written.has(key)) put(key, changes.get(key));
    }
    for (const [key, value] of changes) {
      if (!written.has(key)) put(key, value);
    }
    const lines = next.length ? ['', ...next, ''] : [''];
    if (body !== undefined) lines.push(...bodyLines(body));
    return { start: metadata.start, end: body === undefined ? metadata.cursor : metadata.limit, lines };
  }

  function recordDetailsEdits(record, values) {
    const company = (values.公司 ?? record.company).trim();
    const role = (values.岗位 ?? record.role).trim();
    if (!company) throw new Error('请填写公司。');
    const changes = [metadataEdit(record, record.metadata, values)];
    if (!record.title || company !== record.company || role !== record.role) {
      const title = [company, role].filter(Boolean).join(' · ');
      changes.push(headingEdit(record.title, `# ${title}`));
    }
    return changes;
  }

  function recruitmentEdits(record, values) {
    const changed = Object.entries(values).some(([key, value]) => value.trim() !== (record.recruitment.fields[key] ?? ''));
    if (!changed) return [];
    const section = metadataEdit(record, record.recruitment, values);
    if (!record.recruitmentPart) section.lines.unshift('', '## 招聘信息');
    return [section];
  }

  function editRecruitment(record, { 岗位: role, ...values }) {
    const changes = role.trim() === record.role ? [] : recordDetailsEdits(record, { 岗位: role });
    return applySourceEdits(record, ...changes, ...recruitmentEdits(record, values));
  }

  function technologyNames(value = '') {
    return value.split(/[、,，;；]/).map((name) => name.trim()).filter(Boolean);
  }

  function newRecordMarkdown({ 公司, 岗位, 状态, 状态颜色, ...requirements }) {
    const company = 公司.trim();
    const role = 岗位.trim();
    if (!company) throw new Error('请填写公司。');
    const label = [company, role].filter(Boolean);
    const lines = [
      `# ${label.join(' · ')}`, '', ...metadataLines({ 公司: company, 岗位: role, 状态, 状态颜色: presetColor(状态颜色) }), '',
      '## 招聘信息', '', ...metadataLines(requirements), '', '## 工作内容', '', '## 个人评价', '',
      '## 复盘', '', '### 查漏补缺', '', '## 关键总结', '',
    ];
    return { name: label.join(' - '), markdown: lines.join('\n') };
  }

  function insertBlock(record, at, lines) {
    return applySourceEdits(record, { start: at, end: at, lines: ['', ...lines, ''] });
  }

  function roundValues(record, round, values) {
    const { 轮次序号, 轮次名称, 备注: notes, 代码考察: coding, 结果颜色, ...fields } = values;
    const number = Number(轮次序号);
    const name = 轮次名称.trim();
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('请填写有效的轮次序号。');
    if (!name) throw new Error('请填写轮次名称。');
    if (number !== Number(round?.number) && record.rounds.some((item) => Number(item.number) === number)) {
      throw new Error('这个轮次序号已存在，请换一个。');
    }
    return { number: String(number), name, notes, fields: {
      ...fields, 结果颜色: presetColor(结果颜色), 代码考察: coding === '' ? '' : coding === 'yes',
    } };
  }

  function questionNotes({ [interviewerQuoteTitle]: quote = '', 现场回答: reply, 题目复盘: review, 其他笔记: extra = '' }, question) {
    if (question && quote === question.quote && reply === question.reply &&
        review === question.review && extra === question.otherNotes) return question.body;
    const sections = [];
    const quoteText = withoutOuterBlankLines(quote);
    if (quoteText) {
      const markdown = quote === question?.quote ? question.quoteMarkdown
        : quoteText.split('\n').map((line) => line ? `> ${line}` : '>').join('\n');
      sections.push(`#### ${interviewerQuoteTitle}\n\n${markdown}`);
    }
    if (reply.trim()) sections.push(`#### 现场回答\n\n${withoutOuterBlankLines(reply)}`);
    if (review.trim()) sections.push(`#### 复盘\n\n${withoutOuterBlankLines(review)}`);
    if (extra.trim()) {
      const text = withoutOuterBlankLines(extra);
      sections.push(/^ {0,3}####\s/.test(text) ? text : `#### 其他笔记\n\n${text}`);
    }
    return sections.join('\n\n');
  }

  function taskLines({ question, answer, sources = [] }, { prefix = '- ', done = false } = {}) {
    const title = question.trim();
    if (!title) throw new Error('请填写问题。');
    const indent = ' '.repeat(prefix.length);
    const lines = [`${prefix}[${done ? 'x' : ' '}] ${title}`];
    if (sources.length) {
      const metadata = JSON.stringify(sources).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
      lines.push(`${indent}<!-- 关联面试: ${metadata} -->`);
    }
    const text = withoutOuterBlankLines(answer);
    if (text) lines.push('', ...text.split('\n').map((line) => line ? indent + line : ''));
    return lines;
  }

  const noteTitles = { workContent: '工作内容', personalReview: '个人评价', tasks: '查漏补缺' };

  function noteEdit(record, key, body) {
    const { noteParts, lines } = record;
    const part = noteParts[key];
    const text = ['', ...bodyLines(body)];
    if (part) return { start: part.end, end: part.limit, lines: text };

    const fallback = noteParts.keyNotes?.start ?? lines.length;
    const review = noteParts.review;
    const title = noteTitles[key];
    if (key === 'workContent') {
      const at = record.offers.at(-1)?.part.limit ?? record.rounds.at(-1)?.part.limit ?? noteParts.personalReview?.start ?? review?.start ?? fallback;
      return { start: at, end: at, lines: ['', `## ${title}`, ...text] };
    }
    if (key === 'personalReview') {
      const at = review?.start ?? fallback;
      return { start: at, end: at, lines: ['', `## ${title}`, ...text] };
    }
    if (!review) return { start: fallback, end: fallback, lines: ['', '## 复盘', '', `### ${title}`, ...text] };
    return { start: review.limit, end: review.limit, lines: ['', `### ${title}`, ...text] };
  }

  function parseInterviewDate(value) {
    const match = datePattern.exec(value);
    if (!match) return null;
    const [, year, month, dayOfMonth, clock] = match;
    const day = `${year}-${month.padStart(2, '0')}-${dayOfMonth.padStart(2, '0')}`;
    const date = calendarDate(day);
    if (Number.isNaN(date.valueOf()) || calendarDayKey(date) !== day) return null;
    const time = clock?.padStart(5, '0') || '';
    return { day, time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : '' };
  }

  function dateKey(value) {
    const parsed = parseInterviewDate(value);
    return parsed ? `${parsed.day}T${parsed.time || '00:00'}` : '';
  }

  function compareDates(left, right) {
    return dateKey(left).localeCompare(dateKey(right));
  }

  function latestOffer(offers, initial) {
    return offers.reduce((latest, offer) => (
      !latest || compareDates(offer.issuedAt, latest.issuedAt) >= 0 ? offer : latest
    ), initial);
  }

  function latestRoundSchedule(rounds) {
    let latestNumber = -1;
    let schedule;
    for (const round of rounds) {
      const number = Number(round.number);
      if (number < latestNumber) continue;
      for (const [label, value] of [['计划', round.plannedAt], ['面试', round.interviewAt], ['约面', round.invitedAt]]) {
        const key = dateKey(value);
        if (!key) continue;
        latestNumber = number;
        schedule = { label, value, key };
        break;
      }
    }
    return schedule;
  }

  function dateValue(value, compact = false) {
    const parsed = parseInterviewDate(value);
    if (!parsed) return node('span', '', value || '待补记');
    const { day, time: clock } = parsed;
    const time = node('time', 'date-time', compact ? day.slice(5).replace('-', '.') : value);
    time.dateTime = clock ? `${day}T${clock}` : day;
    if (compact) time.title = value;
    return time;
  }

  function totals(rounds) {
    const held = rounds.filter((round) => round.held);
    const known = held.map((round) => round.duration).filter((duration) => duration !== null);
    const duration = known.length ? Math.round(known.reduce((sum, value) => sum + value, 0) * 10) / 10 : null;
    return { held: held.length, duration };
  }

  function sourceKey({ path, id, kind = 'interview' }) {
    return JSON.stringify([kind, path, id]);
  }

  function summarizeRecords(allRecords) {
    const ordered = [...allRecords].sort((left, right) => (
      (right.schedule?.key ?? '').localeCompare(left.schedule?.key ?? '')
    ));
    const records = ordered.filter((record) => !record.archived);
    const archivedRecords = ordered.filter((record) => record.archived);
    const interviewSources = new Map();
    const interviewsByQuestion = new Map();
    for (const record of ordered) {
      for (const round of record.rounds) {
        const name = round.name === '面试' ? '' : ` ${round.name}`;
        const title = `${record.label} · 第 ${round.number} 轮${name}`;
        const date = round.interviewAt || (round.plannedAt && `计划 ${round.plannedAt}`);
        const context = [date, round.platform, roundProgress(round), record.archived && '已归档'].filter(Boolean).join(' · ');
        const label = [title, context].filter(Boolean).join(' · ');
        const source = { path: record.path, id: round.referenceId, title, context, label, record, round };
        const key = sourceKey(source);
        interviewSources.set(key, interviewSources.has(key) ? null : source);
        for (const question of round.questions) {
          const oldKey = sourceKey({ path: record.path, id: question.referenceId, kind: 'question' });
          const previous = interviewsByQuestion.get(oldKey);
          interviewsByQuestion.set(oldKey, previous === undefined || previous === key ? key : null);
        }
      }
    }
    const allTasks = records.flatMap((record) => record.tasks.map((task) => ({ ...task, record })));
    const overall = totals(records.flatMap((record) => record.rounds));
    const pendingTasks = allTasks.filter((task) => !task.done).length;
    return { records, archivedRecords, allTasks, overall, pendingTasks, interviewSources, interviewsByQuestion };
  }

  function statusPill(label, tone) {
    if (!tone) {
      if (/未通过|淘汰|取消/.test(label)) tone = 'miss';
      else if (/已通过|^通过$/.test(label)) tone = 'good';
      else if (/待面试|待反馈|已约面|已改期/.test(label)) tone = 'wait';
      else if (label === '进行中') tone = 'active';
      else tone = 'neutral';
    }
    return node('span', `pill tone-${tone}`, label);
  }

  function answerPill(answer) {
    const { label, tone } = answerKinds[answer];
    return statusPill(label, tone);
  }

  function offerPill(offer) {
    return statusPill(`Offer · ${offer.status}`, offerStates.get(offer.status));
  }

  function recordLink(record, anchor = '') {
    return `#record/${encodeURIComponent(record.path)}${anchor ? `/${anchor}` : ''}`;
  }

  function projectLink(project) {
    return `#projects/${encodeURIComponent(project.path)}`;
  }

  function knowledgeLink(note) {
    return `#summary/${encodeURIComponent(note.path)}`;
  }

  function link(label, href, className = '') {
    const element = node('a', className, label);
    element.href = href;
    return element;
  }

  const downloads = new Map();
  function setDownload(element, path, source) {
    let cached = downloads.get(path);
    if (!cached || cached.source !== source) {
      if (cached) URL.revokeObjectURL(cached.url);
      cached = { source, url: URL.createObjectURL(new Blob([source], { type: 'text/markdown;charset=utf-8' })) };
      downloads.set(path, cached);
    }
    element.href = cached.url;
    element.download = path.split('/').at(-1);
  }

  function downloadButton(label, path, source) {
    const element = node('a', 'button button-outline');
    const icon = node('span', 'icon icon-download');
    icon.setAttribute('aria-hidden', 'true');
    element.append(icon, label);
    setDownload(element, path, source);
    return element;
  }

  const documentArchivePrefixes = {
    project: '<!-- 面试手记：已归档项目 -->\n\n',
    knowledge: '<!-- 面试手记：已归档知识点 -->\n\n',
  };
  const knowledgeFields = new Set(['分类']);
  const uncategorized = '未分类';
  let data = JSON.parse(byId('interviews-data').textContent);
  const privacyVersion = () => data.companyPrivacy?.version ?? '';
  const editor = window.createInterviewEditor(data.editable === true, applySavedDocument, editorParagraphLayout,
    paragraphOffset, privacyVersion, data.storageVersion);
  const management = editor.enabled && data.management === true;
  const projectManagement = management && Array.isArray(data.projects);
  const knowledgeManagement = management && Array.isArray(data.knowledge);
  let allRecords = data.records.map(readRecord);
  let projects = (data.projects ?? []).map((entry) => readTitledDocument(entry, 'project'));
  let knowledgeNotes = (data.knowledge ?? []).map((entry) => readTitledDocument(entry, 'knowledge'));
  let catalog = summarizeRecords(allRecords);

  const search = byId('record-search');
  const recordList = byId('record-list');
  const detail = byId('record-detail');
  const summaryView = byId('summary-view');
  const projectsView = byId('projects-view');
  const searchText = (record) => `${record.label}\n${record.status}\n${record.source}`.normalize('NFKC').toLowerCase();
  let searchIndex = new Map(allRecords.map((record) => [record.path, searchText(record)]));
  let activeRecord;
  let activeView;
  let showingArchives = false;
  let summaryNeedsUpdate = false;
  let projectsNeedUpdate = false;

  function setupStorageDialog() {
    const open = byId('storage-open');
    const dialog = byId('storage-dialog');
    const form = byId('storage-form');
    const path = byId('storage-path');
    const current = byId('storage-current');
    const error = byId('storage-error');
    const save = byId('storage-save');
    const copy = byId('storage-copy');
    let defaultPath = '';
    let busy = false;
    open.hidden = false;
    function sync() {
      save.disabled = busy || !path.value.trim() || path.value.trim() === current.textContent;
      save.textContent = copy.checked ? '复制并切换' : '切换目录';
    }
    async function request(action) {
      if (busy) return;
      busy = true;
      error.hidden = true;
      for (const control of form.elements) control.disabled = true;
      try {
        const response = await fetch('/api/interviews/storage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, folder: path.value.trim(), copy: copy.checked, storageVersion: data.storageVersion }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.defaultFolder) throw new Error(result.message || '请重新启动本机面试记录服务。');
        if (action === 'switch') {
          history.replaceState(null, '', location.pathname + location.search);
          location.reload();
          return;
        }
        defaultPath = result.defaultFolder;
        if (action === 'get') current.textContent = result.folder;
        if (result.folder) path.value = result.folder;
      } catch (cause) {
        error.textContent = cause instanceof TypeError ? '连接中断，请刷新确认当前目录。' : cause.message;
        error.hidden = false;
      } finally {
        busy = false;
        for (const control of form.elements) control.disabled = false;
        sync();
      }
    }
    open.addEventListener('click', async () => {
      form.reset();
      current.textContent = '读取中…';
      dialog.showModal();
      await request('get');
      path.focus();
      path.select();
    });
    dialog.addEventListener('close', () => {
      form.reset();
      current.textContent = '';
    });
    dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
    byId('storage-cancel').addEventListener('click', () => dialog.close());
    byId('storage-choose').addEventListener('click', () => request('choose'));
    byId('storage-default').addEventListener('click', () => { path.value = defaultPath; sync(); });
    form.addEventListener('input', sync);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!save.disabled) request('switch');
    });
  }
  if (management) setupStorageDialog();

  byId('record-panel-actions').hidden = !(management || catalog.archivedRecords.length);
  byId('create-record').hidden = !management;
  byId('create-record').addEventListener('click', openNewRecord);

  function renderMetrics() {
    const { records, overall, pendingTasks } = catalog;
    byId('total-records').textContent = records.length;
    byId('total-rounds').textContent = overall.held;
    const duration = byId('total-duration');
    const durationText = overall.duration === null ? '—' : `${overall.duration}分钟`;
    if (duration.textContent !== durationText) {
      duration.textContent = overall.duration ?? '—';
      if (overall.duration !== null) duration.append(node('span', 'metric-unit', '分钟'));
    }
    byId('total-tasks').textContent = pendingTasks;
  }

  function updateTemplateDownload() {
    const template = byId('template-link');
    if (data.template) setDownload(template, data.template.path, data.template.markdown);
    else template.removeAttribute('href');
    template.hidden = !data.template;
  }

  function updateSelectedLink() {
    const current = activeRecord ? recordLink(activeRecord) : '';
    for (const entry of recordList.querySelectorAll('a')) {
      if (entry.getAttribute('href') === current) entry.setAttribute('aria-current', 'true');
      else entry.removeAttribute('aria-current');
    }
  }

  function renderList() {
    const query = search.value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
    const available = showingArchives ? catalog.archivedRecords : catalog.records;
    const filtered = available.filter((record) => query.every((word) => searchIndex.get(record.path).includes(word)));
    const selectedScope = showingArchives ? 'archived-records' : 'current-records';
    byId('current-records').removeAttribute('aria-current');
    byId('archived-records').removeAttribute('aria-current');
    byId(selectedScope).setAttribute('aria-current', 'page');
    recordList.replaceChildren(...filtered.map((record) => {
      const item = node('li');
      const entry = link('', recordLink(record), 'record-option');
      const head = node('span', 'option-head');
      head.classList.toggle('option-head-long-status', [...record.status].length > 3);
      head.append(node('span', 'option-company', record.company), statusPill(record.status, statusTones.get(record.statusColor)));
      entry.append(head);
      if (record.role) entry.append(node('span', 'option-role', record.role));
      const metadata = node('span', 'option-meta');
      metadata.append(node('span', '', `${record.rounds.length} 轮`));
      if (record.schedule) {
        const { label, value } = record.schedule;
        const date = node('span');
        date.append(`${label} `, dateValue(value, true));
        metadata.append(date);
      }
      if (record.offers.length) metadata.append(offerPill(latestOffer(record.offers)));
      entry.append(metadata);
      item.append(entry);
      return item;
    }));
    byId('record-count').textContent = `${filtered.length} 条`;
    byId('list-empty').hidden = !!filtered.length;
    byId('list-empty').textContent = available.length ? '未找到匹配的记录。' : showingArchives ? '还没有归档记录。' : '还没有面试记录。';
    updateSelectedLink();
  }

  function info(label, value) {
    const entry = node('div');
    const description = node('dd');
    description.append(value);
    entry.append(node('dt', '', label), description);
    return entry;
  }

  function field(key, value, settings = {}) {
    return { key, label: key, value, ...settings };
  }

  function actionButton(label, onClick, style = 'outline') {
    const button = node('button', `button button-${style}`, label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    return button;
  }

  function editButton(record, anchor, title, fields, update, label = title) {
    const hash = record.kind === 'project' ? projectLink(record) : recordLink(record, anchor);
    const button = actionButton(label, () => editor.open(record, title, typeof fields === 'function' ? fields() : fields, update, hash), 'quiet');
    button.classList.add('edit-action');
    button.dataset.focusKey = `${anchor}:${title}`;
    button.hidden = !editor.enabled;
    if (label !== title) button.setAttribute('aria-label', title);
    return button;
  }

  function removeButton(record, entry, { label, description, after, original }) {
    const button = actionButton(label, () => editor.confirm(record, label, description,
      () => applySourceEdits(record, { start: entry.start, end: entry.limit ?? entry.end, lines: [] }),
      recordLink(record, after), {
        action: '移除', danger: true, message: `已${label}。`, undoHash: recordLink(record, original),
      }), 'quiet');
    button.classList.add('remove-action');
    return button;
  }

  function savedCheckbox(record, anchor, label, checked, change) {
    const input = node('input');
    input.type = 'checkbox';
    input.checked = checked === true;
    input.indeterminate = checked === null;
    input.disabled = !editor.enabled;
    input.setAttribute('aria-label', label);
    input.dataset.focusKey = `${anchor}:${label}`;
    input.addEventListener('change', async () => {
      const restoreFocus = document.activeElement === input ? input : undefined;
      input.disabled = true;
      try {
        await editor.save(record, change(input.checked), recordLink(record, anchor), { restoreFocus });
      } catch (error) {
        input.checked = checked === true;
        input.indeterminate = checked === null;
        editor.showFeedback(error.message, true);
      } finally {
        input.disabled = !editor.enabled;
      }
    });
    return input;
  }

  function recordInputs(record) {
    const storedStatus = record?.metadata.fields.状态 || '';
    const color = storedStatus && storedStatus !== automaticStatus ? presetColor(record?.metadata.fields.状态颜色) : '';
    const status = automaticStatuses.has(storedStatus) && !color ? automaticStatus : storedStatus;
    return [
      field('公司', record?.company, { required: true }), field('岗位', record?.role),
      field('状态', status, {
        label: '流程状态', wide: !record,
        options: recordStatuses.map((value) => [value, value]),
        customLabel: '自定义状态',
        customColors: { key: '状态颜色', value: color, options: statusColorChoices },
      }),
    ];
  }

  function agreedSalaryInput(fields) {
    return field('约定薪资', fields.约定薪资, { placeholder: '例如 300 元/天，可留空' });
  }

  function recruitmentInputs(fields = {}) {
    return [
      field('预设薪资', fields.预设薪资, { placeholder: '区间及单位' }),
      agreedSalaryInput(fields),
      field('地点', fields.地点),
      field('学历要求', fields.学历要求),
      field('专业要求', fields.专业要求, { wide: true }),
      field('技术栈', fields.技术栈, { label: '要求技术栈', placeholder: '多个技术用顿号隔开', wide: true }),
    ];
  }

  function openNewRecord() {
    editor.openCreate([...recordInputs(), ...recruitmentInputs()], newRecordMarkdown, (result) => recordLink(result, 'active-record'));
  }

  function recordEditButton(record) {
    const inputs = [...recordInputs(record), agreedSalaryInput(record.recruitment.fields)];
    return editButton(record, 'active-record', '编辑资料', inputs, ({ 约定薪资, ...values }) => {
      const storedStatus = record.metadata.fields.状态 || '';
      const keepStatus = values.状态.trim() === automaticStatus && automaticStatuses.has(storedStatus);
      const details = { ...values, 状态: keepStatus ? storedStatus : values.状态, 状态颜色: presetColor(values.状态颜色) };
      return applySourceEdits(record, ...recordDetailsEdits(record, details), ...recruitmentEdits(record, { 约定薪资 }));
    });
  }

  function archiveButton(record) {
    const action = record.archived ? '恢复记录' : '归档记录';
    const description = record.archived ? '恢复后，这份记录会重新出现在当前列表和汇总中。' : '归档会将这份记录移出当前列表和汇总，可在「已归档」中恢复。';
    const route = record.archived ? recordLink(record, 'active-record') : '#records';
    return actionButton(action, () => editor.confirm(record, action, description, () => (
      applySourceEdits(record, metadataEdit(record, record.metadata, { 归档: record.archived ? '' : '是' }))
    ), route, { action: record.archived ? '恢复' : '归档', message: record.archived ? '已恢复记录。' : '已归档记录。', navigate: true }), 'quiet');
  }

  function recruitmentEditButton(record) {
    const inputs = [field('岗位', record.role, { label: '招聘岗位', wide: true }), ...recruitmentInputs(record.recruitment.fields)];
    return editButton(record, 'recruitment', '编辑招聘信息', inputs, (values) => editRecruitment(record, values));
  }

  function roundInputs(record, round) {
    const time = { placeholder: 'YYYY-MM-DD HH:mm' };
    const number = round?.number ?? Math.max(0, ...record.rounds.map((item) => Number(item.number)).filter(Number.isSafeInteger)) + 1;
    const coding = round?.coding == null ? '' : round.coding ? 'yes' : 'no';
    return [
      field('轮次序号', number, { required: true, pattern: '[0-9]+', inputMode: 'numeric' }),
      field('轮次名称', round?.name || '面试', { required: true }),
      field('约面时间', round?.invitedAt, time),
      field('计划面试时间', round?.plannedAt, time),
      field('面试时间', round?.interviewAt, { ...time, label: '实际面试时间' }),
      field('平台', round?.platform, { label: '面试平台' }),
      field('时长', round?.durationText, { placeholder: '例如 44 分钟' }),
      field('结果', round?.result, {
        label: '轮次结果',
        options: [['', '未填写'], ...roundResults.map((result) => [result, result])],
        customLabel: '自定义结果',
        customColors: { key: '结果颜色', value: round?.resultColor ?? '', options: statusColorChoices },
      }),
      field('代码考察', coding, { options: [['', '待标记'], ['yes', '有考察'], ['no', '无考察']] }),
      field('备注', round?.notes, { label: '面试备注', multiline: true, rows: 4 }),
    ];
  }

  function roundEditButton(record, round) {
    return editButton(record, round.anchor, '编辑面试情况', roundInputs(record, round), (values) => {
      const { number, name, notes, fields } = roundValues(record, round, values);
      if (number !== round.number && !round.metadata.fields.轮次标识) fields.轮次标识 = round.referenceId;
      const changes = [metadataEdit(record, round.metadata, fields, notes)];
      if (number !== round.number || name !== round.name) changes.push(headingEdit(round.part, `## 第 ${number} 轮 · ${name}`));
      if (number !== round.number) {
        for (const question of round.questions) {
          if (!question.metadata.fields.题目标识) changes.push(metadataEdit(record, question.metadata, { 题目标识: question.referenceId }));
        }
      }
      return applySourceEdits(record, ...changes);
    });
  }

  function offerInputs(offer) {
    return [
      field('下发时间', offer?.issuedAt, {
        label: 'Offer 下发时间', placeholder: 'YYYY-MM-DD HH:mm', required: !offer || !!offer.issuedAt, pattern: '.*\\S.*',
      }),
      field('Offer 状态', offer?.status ?? '已下', { options: [...offerStates.keys()].map((state) => [state, state]) }),
    ];
  }

  function offerValues(values) {
    const value = values.下发时间.trim().replace('：', ':');
    const slot = parseInterviewDate(value);
    if (value && (!slot || datePattern.exec(value)?.[0] !== value || (value.includes(':') && !slot.time))) {
      throw new Error('请填写有效的下发时间，格式为 YYYY-MM-DD HH:mm，也可只填日期。');
    }
    return { 下发时间: slot ? [slot.day, slot.time].filter(Boolean).join(' ') : '', 'Offer 状态': values['Offer 状态'] };
  }

  function addRoundButton(record) {
    const at = record.rounds.at(-1)?.part.limit ?? record.recruitmentPart?.limit ?? record.metadata.limit;
    const destination = ({ 事件类型 }) => recordLink(record, 事件类型 === 'offer'
      ? `offer-${record.offers.length + 1}` : `round-${record.rounds.length + 1}`);
    return actionButton('添加轮次', () => editor.open(record, '添加面试轮次', roundInputs(record), ({ 事件类型, ...values }) => {
      if (事件类型 === 'offer') {
        const offer = offerValues(values);
        return insertBlock(record, record.offers.at(-1)?.part.limit ?? at, offerLines(offer.下发时间, offer['Offer 状态']));
      }
      const { number, name, notes, fields } = roundValues(record, null, values);
      fields.轮次标识 = crypto.randomUUID();
      return insertBlock(record, at, [`## 第 ${number} 轮 · ${name}`, '', ...metadataLines(fields), '', ...bodyLines(notes)]);
    }, destination, { navigate: true, offerFields: offerInputs() }));
  }

  function questionInputs(question) {
    const answers = Object.entries(answerKinds).map(([key, kind]) => [key, kind.label]);
    const inputs = [
      field('题目', question?.title, { required: true, wide: true }),
      field('作答', question?.answer ?? 'unrecorded', { label: '作答情况', options: answers }),
      field(interviewerQuoteTitle, question?.quote, { label: `${interviewerQuoteTitle}（选填）`, multiline: true, rows: 3 }),
      field('现场回答', question?.reply, { multiline: true, rows: 4 }),
      field('题目复盘', question?.review, { multiline: true, rows: 3 }),
    ];
    if (question?.otherNotes) inputs.push(field('其他笔记', question.otherNotes, { label: '其他笔记（Markdown）', multiline: true, rows: 4 }));
    return inputs;
  }

  function questionEditButton(record, question) {
    return editButton(record, question.anchor, '编辑题目', questionInputs(question), (values) => {
      const title = values.题目.trim();
      if (!title) throw new Error('请填写题目。');
      const answer = values.作答 === question.answer ? question.metadata.fields.作答 || '' : answerKinds[values.作答].values[0];
      const fields = { 作答: answer };
      if (title !== question.title && !question.metadata.fields.题目标识) fields.题目标识 = question.referenceId;
      const changes = [metadataEdit(record, question.metadata, fields, questionNotes(values, question))];
      if (title !== question.title) changes.push(headingEdit(question.part, `### ${question.prefix}${title}`));
      return applySourceEdits(record, ...changes);
    }, '编辑');
  }

  function addQuestionButton(record, round) {
    const number = Math.max(round.questions.length, ...round.questions.map((item) => Number.parseInt(item.prefix, 10)).filter(Number.isSafeInteger)) + 1;
    const anchor = `${round.anchor.replace('round-', 'question-')}-${round.questions.length + 1}`;
    return actionButton('添加题目', () => editor.open(record, '添加面试题目', questionInputs(), (values) => {
      const title = values.题目.trim();
      if (!title) throw new Error('请填写题目。');
      const answer = answerKinds[values.作答].values[0];
      const fields = { 作答: answer, 题目标识: crypto.randomUUID() };
      return insertBlock(record, round.part.limit, [`### ${number}. ${title}`, '', ...metadataLines(fields), '', ...bodyLines(questionNotes(values))]);
    }, recordLink(record, anchor), { navigate: true }));
  }

  function noteEditButton(record, key, anchor, value) {
    const name = noteTitles[key];
    const inputs = [field('内容', value, { label: `${name}（Markdown）`, multiline: true })];
    return editButton(record, anchor, `编辑${name}`, inputs, ({ 内容: body }) => {
      if (!body.trim() && !value.trim()) return record.source;
      return applySourceEdits(record, noteEdit(record, key, body));
    }, '编辑');
  }

  function renderRecordHeader(record) {
    const header = node('section', 'record-header surface');
    header.id = 'active-record';
    header.tabIndex = -1;
    header.setAttribute('aria-labelledby', 'record-title');
    const headline = node('div', 'record-headline');
    const who = node('div');
    const name = node('div', 'record-name');
    const title = node('h2', '', record.company);
    title.id = 'record-title';
    name.append(title, statusPill(record.status, statusTones.get(record.statusColor)));
    if (record.offers.length) name.append(offerPill(latestOffer(record.offers)));
    if (record.archived) name.append(statusPill('已归档'));
    who.append(name);
    if (record.role) who.append(node('p', 'record-role', record.role));
    const actions = node('div', 'item-actions');
    const raw = [field('Markdown', record.source, { multiline: true, required: true, rows: 16 })];
    actions.append(recordEditButton(record), editButton(record, 'active-record', '编辑整份 Markdown', raw, (values) => values.Markdown),
      downloadButton('下载 Markdown', record.path, record.source));
    if (management) actions.append(archiveButton(record));
    headline.append(who, actions);
    const meta = node('div', 'record-meta');
    const { held, duration } = totals(record.rounds);
    const count = node('span');
    count.append('已面试 ', node('strong', '', `${held}/${record.rounds.length} 轮`));
    meta.append(count);
    if (record.latest || record.next) {
      const latest = node('span');
      latest.append(record.latest ? '最近面试 ' : '计划面试 ', dateValue(record.latest || record.next));
      meta.append(latest);
    }
    if (duration !== null) {
      const timing = node('span');
      timing.append('累计 ', node('strong', '', `${duration} 分钟`));
      meta.append(timing);
    }
    header.append(headline, meta);
    return header;
  }

  function renderRecruitment(record) {
    const card = node('section', 'recruitment-card surface');
    card.id = 'recruitment';
    card.tabIndex = -1;
    const head = node('div', 'section-head');
    const title = node('h2', '', '招聘信息');
    title.id = 'recruitment-title';
    head.append(title, recruitmentEditButton(record));
    card.setAttribute('aria-labelledby', title.id);

    const facts = node('dl', 'recruitment-data');
    const fields = record.recruitment.fields;
    for (const label of recruitmentDetails) {
      facts.append(info(label, fields[label] || node('span', 'recruitment-empty', '待补充')));
    }
    const technologies = technologyNames(fields.技术栈);
    const list = node('ul', 'tech-stack');
    list.append(...technologies.map((technology) => node('li', '', technology)));
    const stack = info('要求技术栈', technologies.length ? list : node('span', 'recruitment-empty', '待补充'));
    stack.className = 'recruitment-stack';
    facts.append(stack);
    card.append(head, facts);
    return card;
  }

  function renderQuestion(question, record, round) {
    const details = node('details', 'question');
    details.id = question.anchor;
    details.dataset.questionKey = JSON.stringify([round.number, question.prefix, question.title]);
    const summary = node('summary');
    const title = node('span', 'question-title');
    title.innerHTML = md.renderInline(question.title, record.env);
    summary.append(answerPill(question.answer), title);
    const notes = node('div', 'question-body');
    notes.append(question.body ? markdown(question.body, record.env) : node('p', 'empty', '暂无题目笔记。'));
    details.append(summary, notes);
    if (!editor.enabled) return details;
    const row = node('div', 'question-entry');
    const actions = node('div', 'item-actions question-actions');
    const edit = questionEditButton(record, question);
    edit.setAttribute('aria-label', `编辑题目 ${question.text}`);
    actions.append(edit);
    if (management) {
      const remove = removeButton(record, question.part, {
        label: '移除题目', description: `将移除「${question.text}」及其面试官原话、现场回答和复盘。保存后可以撤销。`,
        after: round.anchor, original: question.anchor,
      });
      remove.setAttribute('aria-label', `移除题目 ${question.text}`);
      actions.append(remove);
    }
    row.append(details, actions);
    return row;
  }

  function renderOffer(offer, record) {
    const card = node('section', 'offer-card round-head surface');
    card.id = offer.anchor;
    card.tabIndex = -1;
    card.dataset.offer = offerStates.get(offer.status);
    const title = node('div', 'round-title');
    const heading = node('h3', '', 'Offer 事件');
    heading.id = `${offer.anchor}-title`;
    card.setAttribute('aria-labelledby', heading.id);
    title.append(heading, statusPill(offer.status, offerStates.get(offer.status)));
    const time = node('span', 'offer-time');
    time.append('下发时间 ', dateValue(offer.issuedAt));
    const actions = node('div', 'item-actions round-actions');
    actions.append(editButton(record, offer.anchor, '编辑 Offer 事件', offerInputs(offer), (values) =>
      applySourceEdits(record, metadataEdit(record, offer.metadata, offerValues(values))), '编辑'));
    if (management) actions.append(removeButton(record, offer.part, {
      label: '移除 Offer', description: '将移除这条 Offer 事件，面试轮次和约定薪资会保留。保存后可以撤销。',
      after: 'rounds', original: offer.anchor,
    }));
    card.append(title, time, actions);
    return card;
  }

  function renderRound(round, record) {
    const card = node('section', 'round-card surface');
    card.id = round.anchor;
    card.tabIndex = -1;
    const head = node('div', 'round-head');
    const number = node('span', 'round-number', round.number.padStart(2, '0'));
    number.setAttribute('aria-hidden', 'true');
    const title = node('div', 'round-title');
    const heading = node('h3');
    heading.id = `${round.anchor}-title`;
    heading.append(node('span', 'sr-only', `第 ${round.number} 轮 `), round.name);
    const status = round.held && !round.result ? '结果待记录' : roundProgress(round) || '待补记';
    title.append(heading, statusPill(status, status === round.result ? statusTones.get(round.resultColor) : undefined));
    const actions = node('div', 'item-actions round-actions');
    actions.append(roundEditButton(record, round));
    if (management) actions.append(removeButton(record, round.part, {
      label: '移除轮次', description: `将移除第 ${round.number} 轮「${round.name}」及其中的题目和备注。保存后可以撤销。`,
      after: 'rounds', original: round.anchor,
    }));
    head.append(number, title, actions);
    card.setAttribute('aria-labelledby', heading.id);

    const metadata = node('dl', 'round-data');
    const showActual = round.held || round.interviewAt;
    const timing = info(showActual ? '实际面试时间' : '计划面试时间', dateValue(showActual ? round.interviewAt : round.plannedAt));
    if (showActual && round.plannedAt) {
      const plan = node('dd', 'meta-note');
      plan.append('计划 ', dateValue(round.plannedAt));
      timing.append(plan);
    }
    metadata.append(info('约面时间', dateValue(round.invitedAt)), timing,
      info('面试平台', round.platform || '待补记'),
      info('时长', round.durationText || (round.held ? '待补记' : '—')));
    card.append(head, metadata);
    const coding = node('label', 'check-line');
    const checkbox = savedCheckbox(record, round.anchor, '代码考察', round.coding, (checked) => (
      applySourceEdits(record, metadataEdit(record, round.metadata, { 代码考察: checked }))
    ));
    coding.append(checkbox, '代码考察');
    if (round.coding === null) coding.append(node('span', 'count-label', '待标记'));
    card.append(coding);
    if (round.notes) card.append(markdown(round.notes, record.env, 'round-notes'));

    const questionHeader = node('div', 'question-head');
    const questionActions = node('div', 'item-actions');
    questionActions.append(node('span', 'count-label', `${round.questions.length} 道`));
    if (management) questionActions.append(addQuestionButton(record, round));
    questionHeader.append(node('h4', '', '面试问题'), questionActions);
    card.append(questionHeader);
    if (round.questions.length) {
      const questions = node('div', 'questions');
      questions.append(...round.questions.map((question) => renderQuestion(question, record, round)));
      card.append(questions);
    } else {
      card.append(node('p', 'empty', '暂无题目记录。'));
    }
    return card;
  }

  function taskInterviews(references) {
    const interviews = new Map();
    for (const reference of references) {
      const key = sourceKey(reference);
      const interviewKey = reference.kind === 'question' ? catalog.interviewsByQuestion.get(key) : key;
      const interview = catalog.interviewSources.get(interviewKey) || reference;
      interviews.set(sourceKey(interview), interview);
    }
    return [...interviews.values()];
  }

  function taskInputs(task) {
    const selected = new Map(taskInterviews(task?.sources ?? []).map((source) => [sourceKey(source), source]));
    const choices = [];
    for (const [value, source] of catalog.interviewSources) {
      if (source) choices.push({ value, label: source.title, context: source.context });
    }
    for (const [value, source] of selected) {
      if (!source.record) choices.push({ value, label: source.label, context: '面试轮次不可用' });
    }
    return [
      field('问题', task?.question, { required: true, wide: true }),
      field('回答', task?.answer, { label: '回答（Markdown）', multiline: true, rows: 5 }),
      field('关联面试', [...selected.keys()], { label: '关联面试（可多选）', choices }),
    ];
  }

  function taskValues({ 问题: question, 回答: answer, 关联面试: choices }, previous = []) {
    const saved = new Map(taskInterviews(previous).map((source) => [sourceKey(source), source]));
    const sources = choices.map((key) => catalog.interviewSources.get(key) || saved.get(key)).filter(Boolean)
      .map(({ path, id, label, kind }) => ({ path, id, label, ...(kind && { kind }) }));
    return { question, answer, sources };
  }

  function renderTaskReferences(sources) {
    const section = node('div', 'task-references');
    const list = node('ul', 'task-reference-list');
    for (const source of taskInterviews(sources)) {
      const item = node('li');
      if (source.record) {
        const interview = link(source.title, recordLink(source.record, source.round.anchor));
        interview.setAttribute('aria-label', source.label);
        item.append(interview);
        if (source.context) item.append(node('span', 'digest-context', source.context));
      } else {
        item.append(node('span', '', source.label), node('span', 'digest-context', '面试轮次不可用'));
      }
      list.append(item);
    }
    section.append(node('p', 'task-label', '关联面试'), list);
    return section;
  }

  function renderTask(task, record, inSummary = false) {
    const item = node('li', `task${task.done ? ' is-done' : ''}`);
    const body = node('div', 'task-body');
    const title = node('h3', 'task-question');
    const question = task.question || '待补充问题';
    const name = plainInline(question);
    title.innerHTML = md.renderInline(question, record.env);
    const answer = node('div', 'task-answer');
    answer.append(node('p', 'task-label', '回答'), task.answer ? markdown(task.answer, record.env) : node('p', 'task-placeholder', '待填写'));
    body.append(title, answer);
    if (task.sources.length) body.append(renderTaskReferences(task.sources));
    if (inSummary) {
      const context = node('p', 'digest-context task-owner');
      context.append('来自 ', link(record.label, recordLink(record, 'review')));
      body.append(context);
    }

    if (editor.enabled && !inSummary) {
      const check = node('label', 'task-check');
      check.append(savedCheckbox(record, 'review', `标记完成 ${name}`, task.done, (done) => applySourceEdits(record, {
        start: task.start, end: task.start + 1, lines: [`${task.prefix}[${done ? 'x' : ' '}] ${task.firstLine}`],
      })));
      item.append(check);
    } else {
      const marker = node('span', 'task-mark');
      marker.setAttribute('aria-hidden', 'true');
      body.prepend(node('span', 'sr-only', task.done ? '已补缺 ' : '待补缺 '));
      item.append(marker);
    }
    item.append(body);

    if (editor.enabled) {
      const actions = node('div', 'item-actions task-actions');
      const edit = editButton(record, 'review', '编辑补缺项', () => taskInputs(task), (values) => (
        applySourceEdits(record, { start: task.start, end: task.end, lines: taskLines(taskValues(values, task.sources), task) })
      ), '编辑');
      edit.setAttribute('aria-label', `编辑补缺项 ${name}`);
      edit.dataset.focusKey = `review:${record.path}:${task.start}:编辑`;
      actions.append(edit);
      if (management && !inSummary) actions.append(removeButton(record, task, {
        label: '移除补缺项', description: `将移除「${name}」。保存后可以撤销。`,
        after: 'review', original: 'review',
      }));
      item.append(actions);
    }
    return item;
  }

  function renderRecordNote(record, key, anchor) {
    const label = noteTitles[key];
    const value = record[key];
    const section = node('section', `review-card ${anchor} surface`);
    section.id = anchor;
    section.tabIndex = -1;
    const head = node('div', 'section-head');
    const title = node('h2', '', label);
    title.id = `${anchor}-title`;
    head.append(title, noteEditButton(record, key, anchor, value));
    section.setAttribute('aria-labelledby', title.id);
    section.append(head, value ? markdown(value, record.env) : node('p', 'empty', `暂无${label}。`));
    return section;
  }

  function renderReview(record) {
    const review = node('section', 'review-card review-tasks surface');
    review.id = 'review';
    review.tabIndex = -1;
    const head = node('div', 'section-head');
    const title = node('h2', '', '面试复盘');
    title.id = 'review-title';
    const actions = node('div', 'item-actions');
    actions.append(node('span', 'count-label', `${record.tasks.filter((task) => !task.done).length} 项待补`));
    if (management) actions.append(addTaskButton(record));
    head.append(title, actions);
    review.setAttribute('aria-labelledby', title.id);
    review.append(head);
    if (record.tasks.length) {
      const list = node('ul', 'tasks');
      list.setAttribute('aria-label', noteTitles.tasks);
      list.append(...record.tasks.map((task) => renderTask(task, record)));
      review.append(list);
    } else {
      review.append(node('p', 'empty', '暂无补缺项。'));
    }
    if (record.taskNote) review.append(markdown(record.taskNote, record.env));
    return review;
  }

  function addTaskButton(record) {
    const button = actionButton('添加补缺项', () => editor.open(record, '添加补缺项', taskInputs(), (values) => {
      const body = [withoutOuterBlankLines(record.taskSource), taskLines(taskValues(values)).join('\n')].filter(Boolean).join('\n\n');
      return applySourceEdits(record, noteEdit(record, 'tasks', body));
    }, recordLink(record, 'review')));
    button.dataset.focusKey = 'review:添加补缺项';
    return button;
  }

  function renderRecord(record, previous) {
    if (!record) {
      const hint = showingArchives ? '归档的记录会显示在这里。'
        : management ? '点击「新建记录」开始登记面试，或在「保存位置」中选择已有的资料目录。' : '启动本机编辑版后，可以新建记录或切换保存目录。';
      detail.replaceChildren(node('p', 'empty surface', hint));
      return;
    }
    const sameRecord = previous?.path === record.path;
    const openedQuestions = sameRecord ? [...detail.querySelectorAll('.question[open]')] : [];
    const rounds = node('section', 'round-section');
    rounds.id = 'rounds';
    rounds.tabIndex = -1;
    const head = node('div', 'section-head');
    const heading = node('h2', '', '面试轮次');
    heading.id = 'rounds-title';
    head.append(heading);
    const navigation = node('nav', 'round-nav');
    navigation.setAttribute('aria-label', '跳到面试轮次、Offer 事件、工作内容、个人评价或复盘');
    navigation.append(...record.rounds.map((round) => link(`第 ${round.number} 轮`, recordLink(record, round.anchor), 'round-link')));
    record.offers.forEach((offer, index) => navigation.append(link(
      record.offers.length === 1 ? 'Offer' : `Offer ${index + 1}`, recordLink(record, offer.anchor), 'round-link')));
    navigation.append(
      link('工作内容', recordLink(record, 'work-content'), 'round-link'),
      link('个人评价', recordLink(record, 'personal-review'), 'round-link'),
      link('复盘', recordLink(record, 'review'), 'round-link'),
    );
    const actions = node('div', 'item-actions');
    actions.append(navigation);
    if (management) actions.append(addRoundButton(record));
    head.append(actions);
    rounds.setAttribute('aria-labelledby', heading.id);
    rounds.append(head, ...record.rounds.map((round) => renderRound(round, record)));
    rounds.append(...record.offers.map((offer) => renderOffer(offer, record)));
    if (!record.rounds.length && !record.offers.length) rounds.append(node('p', 'empty surface', management ? '暂无面试轮次。' : '暂无轮次。用「## 第 1 轮 · 技术面」标题添加。'));
    detail.replaceChildren(
      renderRecordHeader(record), renderRecruitment(record), rounds,
      renderRecordNote(record, 'workContent', 'work-content'),
      renderRecordNote(record, 'personalReview', 'personal-review'), renderReview(record),
    );
    if (openedQuestions.length) {
      const byQuestion = new Map([...detail.querySelectorAll('.question')].map((item) => [item.dataset.questionKey, item]));
      const sameShape = previous.rounds.length === record.rounds.length &&
        previous.rounds.every((round, index) => round.questions.length === record.rounds[index].questions.length);
      for (const old of openedQuestions) {
        const current = byQuestion.get(old.dataset.questionKey) || (sameShape ? byId(old.id) : null);
        if (current) current.open = true;
      }
    }
  }

  function digestMarkdown(knowledgeGroups) {
    const { records } = catalog;
    const lines = ['# 面试复盘汇总', '', '## 复盘问答'];
    for (const record of records) {
      if (!record.tasks.length) continue;
      lines.push('', `### ${record.label}`);
      for (const task of record.tasks) {
        const answer = task.answer ? `**回答**\n\n${task.answer}` : '';
        lines.push('', ...taskLines({ question: task.question || '待补充问题', answer }, { done: task.done }));
        const interviews = taskInterviews(task.sources);
        if (interviews.length) {
          lines.push('', '  **关联面试**', '');
          for (const interview of interviews) {
            const label = interview.label.replace(/[\\`*_[\]<>]/g, '\\$&');
            lines.push(`  - ${label}${interview.record ? '' : '（面试轮次不可用）'}`);
          }
        }
      }
    }
    lines.push('', '## 知识补全');
    for (const [category, notes] of knowledgeGroups) {
      lines.push('', `### ${escapeHeading(category || uncategorized)}`);
      for (const note of notes) {
        lines.push('', `#### ${escapeHeading(note.name)}`);
        if (note.description) lines.push('', note.description);
      }
    }
    lines.push('', '## 个人评价');
    for (const record of records) {
      if (record.personalReview) lines.push('', `### ${record.label}`, '', record.personalReview);
    }
    return `${lines.join('\n')}\n`;
  }

  function summarySection(title, action) {
    const section = node('section', 'summary-card surface');
    const head = node('div', 'section-head');
    head.append(node('h2', '', title));
    if (action) head.append(action);
    section.append(head);
    return section;
  }

  function renderSummaryReviews() {
    const section = summarySection('个人评价');
    const notes = node('div', 'digest-notes');
    for (const record of catalog.records.filter((item) => item.personalReview)) {
      const item = node('article');
      const heading = node('h3');
      heading.append(link(record.label, recordLink(record, 'personal-review')));
      item.append(heading, markdown(record.personalReview, record.env));
      notes.append(item);
    }
    section.append(notes.childElementCount ? notes : node('p', 'empty', '暂无个人评价。'));
    return section;
  }

  function knowledgeCategory(value = '') {
    const category = value.trim();
    return category === uncategorized ? '' : category;
  }

  function groupKnowledge(notes) {
    const groups = new Map();
    for (const note of notes) {
      if (!groups.has(note.category)) groups.set(note.category, []);
      groups.get(note.category).push(note);
    }
    return [...groups].sort(([left], [right]) => Number(!left) - Number(!right) || left.localeCompare(right, 'zh-CN'));
  }

  function knowledgeInputs({ name, category, description }) {
    const categories = groupKnowledge(knowledgeNotes).map(([category]) => category).filter(Boolean);
    return [
      field('知识点', name, { required: true, wide: true }),
      field('分类', category, {
        options: [['', uncategorized], ...categories.map((category) => [category, category])],
        customLabel: '新分类名称',
        customOptionLabel: '新建分类…',
      }),
      field('内容', description, { label: '内容（Markdown）', multiline: true, rows: 6 }),
    ];
  }

  function knowledgeMarkdown({ 知识点: title, 分类: category, 内容: description }, archived = false) {
    const metadata = metadataLine('分类', knowledgeCategory(category));
    const body = metadata ? `${metadata}\n\n${description}` : description;
    return titledMarkdown('knowledge', title, body, archived);
  }

  function openNewKnowledge(category = '') {
    editor.openCreate(knowledgeInputs({ category }), knowledgeMarkdown,
      knowledgeLink, { title: '添加知识点', message: '已添加知识点。' });
  }

  function openRenameKnowledgeCategory(category, trigger) {
    const members = knowledgeNotes.filter((note) => note.category === category);
    const archived = members.filter((note) => note.archived).length;
    const scope = archived ? `${members.length} 个知识点（含 ${archived} 个归档）` : `${members.length} 个知识点`;
    const description = `将更新 ${scope}的分类。填入已有分类的名称会合并两组。`;
    const inputs = [field('分类名称', category, { required: true, wide: true })];
    editor.openKnowledgeCategoryRename(inputs, description, ({ 分类名称 }) => {
      const name = knowledgeCategory(分类名称);
      if (!name) throw new Error('请输入分类名称。「未分类」为系统分组。');
      if (name === category) return null;
      return {
        category,
        name,
        references: knowledgeNotes.map((note) => ({
          path: note.path,
          revision: note.revision,
          line: note.category === category ? note.categoryLine : null,
        })),
      };
    }, trigger);
  }

  function renderKnowledgeNote(note) {
    const card = node('article', 'knowledge-note');
    card.id = `knowledge-${encodeURIComponent(note.path)}`;
    card.tabIndex = -1;
    const head = node('div', 'section-head');
    const title = node('h3', '', note.name);
    title.id = `${card.id}-title`;
    card.setAttribute('aria-labelledby', title.id);
    head.append(title);
    if (knowledgeManagement) {
      const edit = editButton(note, card.id, '编辑知识点', () => knowledgeInputs(note),
        (values) => knowledgeMarkdown(values, note.archived).markdown, '编辑');
      edit.setAttribute('aria-label', `编辑知识点 ${note.name}`);
      const actions = node('div', 'item-actions');
      actions.append(edit, documentArchiveButton(note, {
        typeName: '知识点', sectionName: '知识补全', sectionHash: '#summary', documentHash: knowledgeLink(note),
      }));
      head.append(actions);
    }
    card.append(head, note.description ? markdown(note.description, note.env) : node('p', 'empty', '暂无内容。'));
    return card;
  }

  function knowledgeGroupId(category, archived) {
    return `knowledge-group-${archived ? 'archived' : 'active'}-${encodeURIComponent(category)}`;
  }

  function knowledgeGroupExpanded(group) {
    return group?.querySelector('.knowledge-group-toggle')?.getAttribute('aria-expanded') === 'true';
  }

  function setKnowledgeGroupExpanded(group, expanded) {
    group.querySelector('.knowledge-group-toggle').setAttribute('aria-expanded', String(expanded));
    group.querySelector('.knowledge-list').hidden = !expanded;
  }

  function renderKnowledgeGroups(groups, archived = false) {
    const list = node('div', 'knowledge-groups');
    for (const [category, notes] of groups) {
      const categoryName = category || uncategorized;
      const group = node('div', 'knowledge-group');
      group.id = knowledgeGroupId(category, archived);
      const header = node('div', 'knowledge-group-head');
      const toggle = node('button', 'knowledge-group-toggle');
      toggle.type = 'button';
      toggle.append(node('span', 'knowledge-group-name', categoryName),
        node('span', 'count-label', `${notes.length} 项`));
      toggle.addEventListener('click', () => setKnowledgeGroupExpanded(group, !knowledgeGroupExpanded(group)));
      header.append(toggle);

      const entries = node('div', 'knowledge-list');
      entries.id = `entries-${group.id}`;
      toggle.setAttribute('aria-controls', entries.id);
      entries.append(...notes.map(renderKnowledgeNote));
      if (knowledgeManagement) {
        const actions = node('div', 'knowledge-group-actions');
        const add = actionButton('添加知识点', () => openNewKnowledge(category), 'quiet');
        add.classList.add('knowledge-group-add');
        add.setAttribute('aria-label', `在「${categoryName}」添加知识点`);
        actions.append(add);
        if (category) {
          const rename = actionButton('重命名', () => openRenameKnowledgeCategory(category, rename), 'quiet');
          rename.id = `rename-${group.id}`;
          rename.setAttribute('aria-label', `重命名分类 ${category}`);
          actions.append(rename);
        }
        header.append(actions);
      }
      group.append(header, entries);
      setKnowledgeGroupExpanded(group, knowledgeGroupExpanded(byId(group.id)));
      list.append(group);
    }
    return list;
  }

  function revealKnowledgeNote(card) {
    const archive = card.closest('#knowledge-archive');
    if (archive) archive.open = true;
    const group = card.closest('.knowledge-group');
    if (group) setKnowledgeGroupExpanded(group, true);
  }

  function renderSummaryKnowledge(activeGroups, archived) {
    const add = knowledgeManagement ? actionButton('添加知识点', () => openNewKnowledge(), 'primary') : null;
    if (add) add.id = 'add-knowledge';
    const section = summarySection('知识补全', add);
    section.append(activeGroups.length ? renderKnowledgeGroups(activeGroups) : node('p', 'empty', '暂无知识点。'));
    if (archived.length) {
      const archive = node('details', 'knowledge-archive');
      archive.id = 'knowledge-archive';
      archive.open = byId('knowledge-archive')?.open ?? false;
      archive.append(node('summary', '', `已归档知识点（${archived.length}）`), renderKnowledgeGroups(groupKnowledge(archived), true));
      section.append(archive);
    }
    return section;
  }

  function renderSummary() {
    const { allTasks, pendingTasks, records } = catalog;
    const knowledge = [...knowledgeNotes].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
    const activeGroups = groupKnowledge(knowledge.filter((note) => !note.archived));
    const actions = node('div', 'item-actions');
    actions.append(node('span', 'count-label', `${pendingTasks} 项待补`));
    if (allTasks.length || activeGroups.length || records.some((record) => record.personalReview)) {
      actions.append(downloadButton('下载汇总', '面试复盘汇总.md', digestMarkdown(activeGroups)));
    }
    const tasksSection = summarySection('复盘问答', actions);
    const tasks = node('ul', 'tasks digest-tasks');
    tasks.append(...[...allTasks].sort((first, second) => Number(first.done) - Number(second.done)).map((task) => renderTask(task, task.record, true)));
    tasksSection.append(allTasks.length ? tasks : node('p', 'empty', '暂无补缺项。'));
    summaryView.replaceChildren(tasksSection, renderSummaryKnowledge(activeGroups, knowledge.filter((note) => note.archived)), renderSummaryReviews());
    summaryNeedsUpdate = false;
  }

  function readTitledDocument({ path, name, markdown: source, revision }, kind) {
    const normalized = source.replace(/\r\n?/g, '\n');
    const prefix = documentArchivePrefixes[kind];
    const archived = normalized.startsWith(prefix);
    const document = archived ? normalized.slice(prefix.length) : normalized;
    const lines = document.split('\n');
    const env = {};
    const first = lines.findIndex((line) => line.trim());
    const heading = markdownHeadings(document, env).find((item) => item.level === 1 && item.start === first);
    const start = heading?.end ?? 0;
    const metadata = kind === 'knowledge' ? readFields(lines, start, lines.length, knowledgeFields) : null;
    const categoryIndex = metadata && [...metadata.keysByLine.keys()].at(-1);
    const archiveLines = archived ? prefix.split('\n').length - 1 : 0;
    return {
      kind, path, revision, source: normalized, archived, env,
      name: (heading && plainInline(heading.title)) || name,
      category: knowledgeCategory(metadata?.fields.分类),
      categoryLine: categoryIndex == null ? null : categoryIndex + archiveLines,
      description: content(lines, metadata?.cursor ?? start, lines.length),
    };
  }

  function projectInputs(project) {
    return [
      field('项目名称', project?.name, { required: true, wide: true }),
      field('项目描述', project?.description, { label: '项目描述（Markdown）', multiline: true, rows: 8,
        placeholder: '项目背景、你的职责和成果', preview: (value) => markdown(value, {}) }),
    ];
  }

  function escapeHeading(title) {
    return title.replace(/[\\`*_~[\]#&<>]/g, '\\$&');
  }

  function titledMarkdown(kind, title, description, archived = false) {
    const name = title.trim();
    if (!name) throw new Error(kind === 'project' ? '请填写项目名称。' : '请填写知识点。');
    const source = [`# ${escapeHeading(name)}`, '', ...bodyLines(description)].join('\n');
    return { kind, name, markdown: archived ? documentArchivePrefixes[kind] + source : source };
  }

  function projectMarkdown({ 项目名称: title, 项目描述: description }, archived = false) {
    return titledMarkdown('project', title, description, archived);
  }

  function openNewProject() {
    editor.openCreate(projectInputs(), projectMarkdown, projectLink, { title: '添加项目', message: '已添加项目。' });
  }

  function documentArchiveButton(document, { typeName, sectionName, sectionHash, documentHash }) {
    const prefix = documentArchivePrefixes[document.kind];
    const action = document.archived ? '恢复' : '归档';
    const description = document.archived
      ? `「${document.name}」会重新显示在${sectionName}。` : `「${document.name}」可在「已归档${typeName}」中恢复。`;
    const button = actionButton(action, () => editor.confirm(document, `${action}${typeName}`, description,
      () => document.archived ? document.source.slice(prefix.length) : prefix + document.source,
      document.archived ? documentHash : sectionHash, {
        action, message: `已${action}${typeName}。`, navigate: document.archived,
        undoHash: document.archived ? undefined : documentHash,
      }), 'quiet');
    button.setAttribute('aria-label', `${action}${typeName} ${document.name}`);
    return button;
  }

  function setProjectExpanded(card, project, expanded) {
    const toggle = card.querySelector('.project-toggle');
    const body = card.querySelector('.project-body');
    if (expanded && !body.childElementCount) {
      body.append(project.description ? markdown(project.description, project.env) : node('p', 'empty', '暂无项目描述。'));
    }
    toggle.setAttribute('aria-expanded', String(expanded));
    body.hidden = !expanded;
  }

  function renderProject(project, expandedIds) {
    const card = node('article', 'project-card surface');
    card.id = `project-${encodeURIComponent(project.path)}`;
    card.tabIndex = -1;
    const head = node('div', 'section-head');
    const title = node('h3', 'project-title');
    title.id = `${card.id}-title`;
    const body = node('div', 'project-body');
    body.id = `${card.id}-body`;
    const toggle = node('button', 'project-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', body.id);
    toggle.append(node('span', '', project.name));
    toggle.addEventListener('click', () => setProjectExpanded(card, project, body.hidden));
    title.append(toggle);
    card.setAttribute('aria-labelledby', title.id);
    head.append(title);
    if (projectManagement) {
      const edit = editButton(project, card.id, '编辑项目描述', projectInputs(project),
        (values) => projectMarkdown(values, project.archived).markdown, '编辑');
      edit.setAttribute('aria-label', `编辑项目描述 ${project.name}`);
      const actions = node('div', 'item-actions');
      actions.append(edit, documentArchiveButton(project, {
        typeName: '项目', sectionName: '项目列表', sectionHash: '#projects', documentHash: projectLink(project),
      }));
      head.append(actions);
    }
    card.append(head, body);
    setProjectExpanded(card, project, expandedIds.has(card.id));
    return card;
  }

  function renderProjects() {
    const ordered = [...projects].sort((first, second) => first.name.localeCompare(second.name, 'zh-CN'));
    const active = ordered.filter((project) => !project.archived);
    const archived = ordered.filter((project) => project.archived);
    const archiveOpen = byId('project-archive')?.open ?? false;
    const expandedIds = new Set([...projectsView.querySelectorAll('.project-toggle[aria-expanded="true"]')]
      .map((toggle) => toggle.closest('.project-card').id));
    const head = node('div', 'section-head');
    head.append(node('h2', '', '项目列表'));
    if (projectManagement) {
      const add = actionButton('添加项目', openNewProject, 'primary');
      add.id = 'add-project';
      head.append(add);
    }

    const list = node('div', 'project-list');
    if (active.length) list.append(...active.map((project) => renderProject(project, expandedIds)));
    else list.append(node('p', 'empty surface', projectManagement ? '点击「添加项目」开始整理项目描述。' : '暂无项目描述。'));
    projectsView.replaceChildren(head, list);
    if (archived.length) {
      const archive = node('details', 'project-archive surface');
      archive.id = 'project-archive';
      archive.open = archiveOpen;
      const entries = node('div', 'project-list');
      entries.append(...archived.map((project) => renderProject(project, expandedIds)));
      archive.append(node('summary', '', `已归档项目（${archived.length}）`), entries);
      projectsView.append(archive);
    }
    projectsNeedUpdate = false;
  }

  const calendarKinds = {
    invite: { label: '约面', tone: 'neutral' },
    planned: { label: '计划面试', tone: 'wait' },
    actual: { label: '实际面试', tone: 'good' },
    former: { label: '原计划', tone: 'former' },
    canceled: { label: '已取消', tone: 'miss' },
  };
  const calendarOutcomeLabels = { passed: '通过', failed: '不通过' };
  const calendarOutcomeByResult = new Map([
    ['已通过', 'passed'], ['通过', 'passed'], ['未通过', 'failed'], ['不通过', 'failed'],
  ]);
  const calendarOutcomeByColor = new Map([['砖红', 'failed'], ['梅紫', 'passed']]);
  const calendarMonthFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', timeZone: 'UTC' });
  const calendarDayFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
  const calendarMonths = byId('calendar-months');
  const calendarMonthTemplate = byId('calendar-month-template');
  const calendarCompanies = byId('calendar-companies');
  const anonymizeCompanies = byId('anonymize-companies');
  const calendarAgendaTitle = byId('calendar-agenda-title');
  const calendarAllDays = byId('calendar-all-days');
  const calendarKeyOffsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
  const calendarReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let calendarMonth = '';
  let calendarSelectedDay = '';
  let calendarRangeEvents;
  let stopCalendarAnimation;
  let updatingPrivacy = false;

  function renderCompanyPrivacy(focusName) {
    const companies = data.companyPrivacy?.companies ??
      [...new Set(allRecords.map((record) => record.company))].map((name) => ({ name, hidden: false }));
    const canToggle = editor.enabled && !!data.companyPrivacy;
    const allAnonymous = companies.every((company) => company.hidden);
    anonymizeCompanies.hidden = !canToggle || !companies.length;
    anonymizeCompanies.disabled = false;
    anonymizeCompanies.textContent = allAnonymous ? '全部显示原名' : '全部匿名';
    anonymizeCompanies.title = allAnonymous ? '取消所有公司的匿名显示，离线版也会恢复原名' : '将所有企业名称替换为代称';
    anonymizeCompanies.onclick = () => changeCompanyPrivacy({ all: true, hidden: !allAnonymous }, anonymizeCompanies);
    if (!canToggle) {
      byId('calendar-companies-help').textContent = '离线版沿用生成时的显示设置。可在本机编辑版中更改。';
    }
    byId('calendar-companies-empty').hidden = companies.length > 0;
    let nextFocus;
    calendarCompanies.replaceChildren(...companies.map((company) => {
      const item = node('li', 'calendar-company');
      item.append(node('span', 'company-name', company.name));
      if (canToggle) {
        const button = actionButton('', () => changeCompanyPrivacy({ company: company.name, hidden: !company.hidden }, button), 'quiet');
        const icon = node('span', 'icon icon-eye');
        icon.setAttribute('aria-hidden', 'true');
        button.append(icon);
        button.classList.add('company-eye');
        button.setAttribute('aria-label', `匿名显示「${company.name}」`);
        button.setAttribute('aria-pressed', String(company.hidden));
        button.title = company.hidden ? '显示公司原名' : '匿名显示公司名称';
        if (company.name === focusName) nextFocus = button;
        item.append(button);
      } else if (company.hidden) {
        item.append(statusPill('已匿名'));
      }
      return item;
    }));
    nextFocus?.focus({ preventScroll: true });
  }

  function applyPrivacyView(view, focusName) {
    for (const { url } of downloads.values()) URL.revokeObjectURL(url);
    downloads.clear();
    renderedMermaid.clear();
    editor.clearStoredFields();
    search.value = '';
    detail.replaceChildren();
    summaryView.replaceChildren();
    projectsView.replaceChildren();
    data = { ...data, ...view };
    byId('interviews-data').textContent = JSON.stringify(data).replaceAll('<', '\\u003c');
    allRecords = data.records.map(readRecord);
    projects = data.projects.map((entry) => readTitledDocument(entry, 'project'));
    knowledgeNotes = data.knowledge.map((entry) => readTitledDocument(entry, 'knowledge'));
    catalog = summarizeRecords(allRecords);
    activeRecord = allRecords.find((record) => record.path === activeRecord?.path);
    searchIndex = new Map(allRecords.map((record) => [record.path, searchText(record)]));

    const [route, path] = location.hash.slice(1).split('/');
    if (path) {
      const destination = route === 'record' && showingArchives ? 'archive' : Object.hasOwn(viewCopy, route) ? route : 'records';
      history.replaceState(null, '', `#${destination}`);
    }
    updateTemplateDownload();
    renderMetrics();
    renderList();
    if (activeView !== 'calendar') {
      renderCalendar();
      renderCompanyPrivacy();
    }
    syncRoute({ focus: false, refresh: true, companyFocus: focusName });
  }

  async function changeCompanyPrivacy(change, button) {
    if (updatingPrivacy) return;
    updatingPrivacy = true;
    calendarCompanies.setAttribute('aria-busy', 'true');
    anonymizeCompanies.disabled = true;
    if (change.all) anonymizeCompanies.textContent = change.hidden ? '匿名中…' : '恢复中…';
    try {
      const response = await fetch('/api/interviews/company-privacy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...change, privacyVersion: privacyVersion(), storageVersion: data.storageVersion }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.view) throw new Error(result.message || '无法保存设置，请确认本地预览已更新并运行。');
      applyPrivacyView(result.view, document.activeElement === button ? result.company : undefined);
      const subject = change.all ? '所有公司' : '该公司';
      editor.showFeedback(`${subject}${change.hidden ? '已匿名' : '已显示原名'}，离线版已同步。`);
    } catch (error) {
      renderCompanyPrivacy(change.company);
      editor.showFeedback(error instanceof TypeError ? '连接中断。请确认本地预览仍在运行。' : error.message, true);
    } finally {
      calendarCompanies.removeAttribute('aria-busy');
      updatingPrivacy = false;
    }
  }

  function calendarDate(day) {
    return new Date(`${day}T00:00:00Z`);
  }

  function calendarDayKey(date) {
    return date.toISOString().slice(0, 10);
  }

  function offsetCalendarMonth(month, offset) {
    const date = calendarDate(`${month}-01`);
    date.setUTCMonth(date.getUTCMonth() + offset);
    return calendarDayKey(date).slice(0, 7);
  }

  function todayInCalendar() {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
  }

  function calendarEventsByDay(months) {
    const entries = [];
    // 描边跟随全公司最新的 Offer，跨岗位、跨月生效，面试结果仍单独决定文字颜色。
    const companyOffers = new Map();
    for (const record of catalog.records) {
      const key = record.company.trim().toLowerCase();
      if (record.offers.length) companyOffers.set(key, latestOffer(record.offers, companyOffers.get(key)));
    }
    for (const record of catalog.records) {
      const companyOffer = companyOffers.get(record.company.trim().toLowerCase());
      const add = (slot, kind, details) => {
        if (!slot || (slot.day && !months.includes(slot.day.slice(0, 7)))) return;
        entries.push({ ...slot, kind, record, companyOffer, ...details });
      };
      for (const round of record.rounds) {
        const plan = parseInterviewDate(round.plannedAt);
        const actual = parseInterviewDate(round.interviewAt);
        add(parseInterviewDate(round.invitedAt), 'invite', { round });
        if (round.canceled) {
          add(plan || actual, 'canceled', { round });
        } else {
          if (plan?.day !== actual?.day) add(plan, actual ? 'former' : 'planned', { round });
          const outcome = calendarOutcomeByColor.get(round.resultColor) ?? calendarOutcomeByResult.get(round.result);
          add(actual, 'actual', { round, outcome });
        }
      }
      for (const offer of record.offers) {
        add(parseInterviewDate(offer.issuedAt) ?? { day: '', time: '' }, 'offer', { offer });
      }
    }
    entries.sort((left, right) => left.day.localeCompare(right.day) ||
      (left.time || '24:00').localeCompare(right.time || '24:00'));
    const days = new Map();
    for (const entry of entries) {
      if (!days.has(entry.day)) days.set(entry.day, []);
      days.get(entry.day).push(entry);
    }
    return days;
  }

  function calendarOutcomeText(outcome) {
    const text = node('span', 'calendar-outcome-text', calendarOutcomeLabels[outcome]);
    text.dataset.outcome = outcome;
    return text;
  }

  function calendarEventStyle({ kind, offer }) {
    return offer ? { label: `Offer · ${offer.status}`, tone: offerStates.get(offer.status) } : calendarKinds[kind];
  }

  function markCalendarEvent(element, { kind, outcome, companyOffer }) {
    element.dataset.kind = kind;
    if (outcome) element.dataset.outcome = outcome;
    if (companyOffer) element.dataset.offer = offerStates.get(companyOffer.status);
  }

  function renderCalendarDay(date, month, today, tabDay) {
    const day = calendarDayKey(date);
    const head = node('span', 'calendar-day-head');
    head.append(node('span', 'calendar-day-number', date.getUTCDate()));
    const cell = node('td');
    cell.setAttribute('role', 'cell');
    if (!day.startsWith(month)) {
      const outside = node('span', 'calendar-day calendar-day-outside');
      outside.setAttribute('aria-hidden', 'true');
      outside.append(head);
      cell.append(outside);
      return cell;
    }
    const entries = calendarRangeEvents.get(day) ?? [];
    const button = node('button', 'calendar-day');
    button.type = 'button';
    button.dataset.day = day;
    button.tabIndex = day === tabDay ? 0 : -1;
    const descriptions = [];
    button.setAttribute('aria-controls', 'calendar-agenda');
    button.setAttribute('aria-pressed', String(day === calendarSelectedDay));
    if (day === today) button.setAttribute('aria-current', 'date');
    if (entries.length) head.append(node('span', 'calendar-day-count', entries.length));
    button.append(head);
    for (const event of entries) {
      const { record, time, outcome, offer, companyOffer } = event;
      const { label, tone } = calendarEventStyle(event);
      const preview = node('span', `calendar-day-event tone-${tone}`);
      markCalendarEvent(preview, event);
      const frame = companyOffer && companyOffer !== offer ? `最新 Offer · ${companyOffer.status}` : '';
      preview.title = [label, time, record.company, calendarOutcomeLabels[outcome], frame].filter(Boolean).join(' · ');
      descriptions.push(preview.title);
      if (offer) preview.append(node('span', 'calendar-offer-label', 'Offer'), ' ');
      preview.append(node('span', 'calendar-day-event-time', time), ' ', node('span', 'calendar-day-event-company', record.company));
      button.append(preview);
    }
    button.setAttribute('aria-label', [calendarDayFormat.format(date), `${entries.length} 项安排`, ...descriptions].join('，'));
    cell.append(button);
    return cell;
  }

  function renderCalendarEntry(event) {
    const { day, time, kind, record, round, offer, outcome } = event;
    const entry = node('li');
    const destination = link('', recordLink(record, (offer ?? round).anchor), 'calendar-entry');
    markCalendarEvent(destination, event);
    const header = node('span', 'calendar-entry-head');
    const { label, tone } = calendarEventStyle(event);
    const clock = dateValue(time ? `${day} ${time}` : day);
    clock.textContent = time || '时间待补';
    header.append(statusPill(label, tone), clock);
    const roundName = round && [`第 ${round.number} 轮`, round.name !== '面试' && round.name].filter(Boolean).join(' ');
    const details = [record.role, roundName, kind !== 'invite' && round?.platform].filter(Boolean).join(' · ');
    const company = node('strong', 'calendar-entry-company', record.company);
    if (outcome) company.append(' ', calendarOutcomeText(outcome));
    destination.append(header, company, node('span', 'calendar-entry-details', details));
    entry.append(destination);
    return entry;
  }

  function renderCalendarAgenda() {
    const agenda = byId('calendar-agenda');
    const date = calendarSelectedDay;
    calendarAgendaTitle.textContent = date ? calendarDayFormat.format(calendarDate(date)) : '两月安排';
    calendarAllDays.hidden = !date;
    const groups = date ? [[date, calendarRangeEvents.get(date) ?? []]] : [...calendarRangeEvents].reverse();
    const list = document.createDocumentFragment();
    for (const [day, entries] of groups) {
      if (!entries.length) continue;
      const group = node('div', 'calendar-agenda-day');
      if (!date) group.append(node('h3', '', day ? calendarDayFormat.format(calendarDate(day)) : 'Offer 下发时间待补'));
      const items = node('ul', 'calendar-agenda-items');
      const ordered = date ? entries : [...entries].sort((left, right) => right.time.localeCompare(left.time));
      items.append(...ordered.map(renderCalendarEntry));
      group.append(items);
      list.append(group);
    }
    agenda.replaceChildren(list.childElementCount ? list : node('p', 'empty', date ? '当天没有安排。' : '这两个月没有安排。'));
  }

  function renderCalendarMonth(month, today) {
    const first = calendarDate(`${month}-01`);
    const panel = calendarMonthTemplate.content.firstElementChild.cloneNode(true);
    panel.dataset.month = month;
    const label = calendarMonthFormat.format(first);
    panel.querySelector('h3').textContent = label;
    const table = panel.querySelector('table');
    table.setAttribute('aria-label', label);
    const tabDay = [calendarSelectedDay, today, `${month}-01`].find((day) => day.startsWith(month));
    const date = new Date(first);
    date.setUTCDate(1 - first.getUTCDay());
    const weeks = document.createDocumentFragment();
    do {
      const week = node('tr');
      week.setAttribute('role', 'row');
      for (let day = 0; day < 7; day++) {
        week.append(renderCalendarDay(date, month, today, tabDay));
        date.setUTCDate(date.getUTCDate() + 1);
      }
      weeks.append(week);
    } while (date.getUTCMonth() === first.getUTCMonth());
    table.tBodies[0].append(weeks);
    return panel;
  }

  function renderCalendarMonths(months, today, animate) {
    const track = calendarMonths.firstElementChild;
    if (!animate || !track?.animate || calendarReducedMotion.matches || !calendarMonths.offsetHeight) {
      stopCalendarAnimation?.();
      const range = node('div', 'calendar-month-window');
      range.append(...months.map((month) => renderCalendarMonth(month, today)));
      calendarMonths.replaceChildren(range);
      return;
    }

    const viewport = calendarMonths.getBoundingClientRect();
    const anchor = track.firstElementChild;
    const anchorPosition = anchor.getBoundingClientRect().top - viewport.top;
    // Keep the rendered tables in place when reversing or advancing during a transition.
    stopCalendarAnimation?.(false);
    const [first, last] = months.map((month) => {
      const existing = track.querySelector(`[data-month="${month}"]`);
      if (existing) return existing;
      const panel = renderCalendarMonth(month, today);
      const following = [...track.children].find((child) => child.dataset.month > month);
      track.insertBefore(panel, following ?? null);
      return panel;
    });
    for (const panel of track.children) {
      panel.inert = panel !== first && panel !== last;
      if (panel.inert) continue;
      panel.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      panel.querySelector(`[data-day="${calendarSelectedDay}"]`)?.setAttribute('aria-pressed', 'true');
      panel.querySelector('[aria-current="date"]')?.removeAttribute('aria-current');
      panel.querySelector(`[data-day="${today}"]`)?.setAttribute('aria-current', 'date');
    }

    const trackTop = track.getBoundingClientRect().top;
    const firstTop = first.getBoundingClientRect().top;
    const start = anchorPosition - (anchor.getBoundingClientRect().top - trackTop);
    const end = trackTop - firstTop;
    const height = last.getBoundingClientRect().bottom - firstTop;
    const timing = { duration: 340, easing: 'cubic-bezier(.22, .72, .27, 1)', fill: 'both' };
    const scrolling = track.animate({ transform: [`translateY(${start}px)`, `translateY(${end}px)`] }, timing);
    const resizing = calendarMonths.animate({ height: [`${viewport.height}px`, `${height}px`] }, timing);

    const finish = (prune = true) => {
      if (stopCalendarAnimation !== finish) return;
      stopCalendarAnimation = null;
      if (prune) track.querySelectorAll('.calendar-month[inert]').forEach((panel) => panel.remove());
      scrolling.cancel();
      resizing.cancel();
    };
    stopCalendarAnimation = finish;
    scrolling.addEventListener('finish', () => finish(), { once: true });
  }

  function calendarDayButton(day) {
    return calendarMonths.querySelector(`.calendar-month:not([inert]) [data-day="${day}"]`);
  }

  function renderCalendar(animate = false) {
    const today = todayInCalendar();
    if (!calendarMonth) calendarMonth = offsetCalendarMonth(today.slice(0, 7), -1);
    const months = [calendarMonth, offsetCalendarMonth(calendarMonth, 1)];
    if (!months.includes(calendarSelectedDay.slice(0, 7))) calendarSelectedDay = '';
    calendarRangeEvents = calendarEventsByDay(months);

    const [first, last] = months.map((month) => calendarDate(`${month}-01`));
    byId('calendar-month-title').textContent = first.getUTCFullYear() === last.getUTCFullYear()
      ? `${first.getUTCFullYear()}年${first.getUTCMonth() + 1}–${last.getUTCMonth() + 1}月`
      : `${calendarMonthFormat.format(first)} – ${calendarMonthFormat.format(last)}`;
    const focusedDay = calendarMonths.contains(document.activeElement) && document.activeElement.dataset.day;
    renderCalendarMonths(months, today, animate);
    if (focusedDay) calendarDayButton(focusedDay)?.focus({ preventScroll: true });
    renderCalendarAgenda();
  }

  function selectCalendarDay(day) {
    calendarDayButton(calendarSelectedDay)?.setAttribute('aria-pressed', 'false');
    calendarSelectedDay = day;
    if (day) calendarDayButton(day)?.setAttribute('aria-pressed', 'true');
    renderCalendarAgenda();
  }

  function showCalendarMonth(month, preserveSelection = false) {
    const monthChanged = month !== calendarMonth;
    calendarMonth = month;
    if (!preserveSelection) calendarSelectedDay = '';
    renderCalendar(monthChanged);
  }

  function shiftCalendarMonth(offset) {
    showCalendarMonth(offsetCalendarMonth(calendarMonth, offset), true);
  }

  const calendarLegend = byId('calendar-legend');
  for (const { label, tone } of Object.values(calendarKinds)) {
    const item = node('li');
    item.append(statusPill(label, tone));
    calendarLegend.append(item);
  }
  const outcomeLegend = node('li', 'calendar-outcome-legend');
  outcomeLegend.append(...Object.keys(calendarOutcomeLabels).map(calendarOutcomeText));
  calendarLegend.append(outcomeLegend);
  const offerLegend = node('li', 'calendar-outcome-legend');
  offerLegend.append(node('span', 'calendar-legend-label', 'Offer 状态边框'));
  for (const [status, tone] of offerStates) {
    const sample = node('span', 'calendar-offer-sample', status);
    sample.dataset.offer = tone;
    offerLegend.append(sample);
  }
  calendarLegend.append(offerLegend);

  byId('calendar-prev').addEventListener('click', () => shiftCalendarMonth(-1));
  byId('calendar-next').addEventListener('click', () => shiftCalendarMonth(1));
  byId('calendar-today').addEventListener('click', () => showCalendarMonth(offsetCalendarMonth(todayInCalendar().slice(0, 7), -1)));
  calendarReducedMotion.addEventListener('change', (event) => {
    if (event.matches) stopCalendarAnimation?.();
  });
  calendarAllDays.addEventListener('click', () => {
    selectCalendarDay('');
    calendarAgendaTitle.focus({ preventScroll: true });
  });
  calendarMonths.addEventListener('click', (event) => {
    const day = event.target.closest('button[data-day]')?.dataset.day;
    if (day) selectCalendarDay(day === calendarSelectedDay ? '' : day);
  });
  calendarMonths.addEventListener('focusin', (event) => {
    if (!event.target.dataset.day) return;
    const previous = event.target.closest('.calendar-month').querySelector('[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    event.target.tabIndex = 0;
  });
  calendarMonths.addEventListener('keydown', (event) => {
    const offset = calendarKeyOffsets[event.key];
    if (!offset || !event.target.dataset.day || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const date = calendarDate(event.target.dataset.day);
    date.setUTCDate(date.getUTCDate() + offset);
    calendarDayButton(calendarDayKey(date))?.focus();
    event.preventDefault();
  });

  function focusSection(element) {
    if (!element) return;
    let target = element;
    if (element.tagName === 'DETAILS') {
      element.open = true;
      target = element.querySelector('summary');
    }
    target.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'start' });
  }

  const viewCopy = {
    records: ['面试记录', '查看招聘要求、每轮面试、现场作答和复盘。'],
    summary: ['复盘汇总', '集中查看复盘问答、知识补全和个人评价。'],
    projects: ['项目描述', '整理面试时要讲的项目、职责和成果。'],
    calendar: ['面试日历', ''],
  };

  function syncRoute({ focus = true, refresh = false, companyFocus } = {}) {
    let [route, path, anchor] = location.hash.slice(1).split('/');
    if (path && data.companyPrivacy?.companies.some((company) => company.hidden)) {
      const documents = { record: allRecords, projects, summary: knowledgeNotes };
      if (Object.hasOwn(documents, route) && !documents[route].some((item) => encodeURIComponent(item.path) === path)) {
        route = route === 'record' ? 'records' : route;
        path = anchor = undefined;
        history.replaceState(null, '', `#${route}`);
      }
    }
    if (!editor.enabled) byId('open-editable').href = `http://127.0.0.1:${data.editorPort || 8767}/interviews.html${location.hash}`;
    const keepView = route === 'main' && !!activeView;
    if (keepView && !refresh) return;
    const previousView = activeView;
    if (!keepView) activeView = Object.hasOwn(viewCopy, route) ? route : 'records';
    const viewChanged = activeView !== previousView;
    if (viewChanged) {
      for (const view of Object.keys(viewCopy)) {
        const current = view === activeView;
        byId(`${view}-view`).hidden = !current;
        const nav = byId(`${view}-nav`);
        if (current) nav.setAttribute('aria-current', 'page');
        else nav.removeAttribute('aria-current');
      }
      const showProjects = activeView === 'projects';
      const showCalendar = activeView === 'calendar';
      byId('page-source').textContent = showProjects ? '项目描述/*.md'
        : activeView === 'summary' ? '*.md · 知识补全/*.md' : '*.md';
      const [title, description] = viewCopy[activeView];
      byId('page-title').textContent = title;
      document.title = showCalendar ? title : `${title} · 面试日历`;
      byId('page-description').textContent = description;
      if (focus) window.scrollTo(0, 0);
    }
    if (activeView === 'calendar') {
      if (refresh || viewChanged) {
        renderCalendar();
        renderCompanyPrivacy(companyFocus);
      }
      if (focus && viewChanged) byId('calendar-month-title').focus({ preventScroll: true });
      return;
    }
    if (activeView === 'projects') {
      if (projectsNeedUpdate || !projectsView.childElementCount) renderProjects();
      const project = path && projects.find((item) => encodeURIComponent(item.path) === path);
      const card = project && byId(`project-${path}`);
      if (focus && card) {
        const archive = card.closest('#project-archive');
        if (archive) archive.open = true;
        setProjectExpanded(card, project, true);
        focusSection(card);
      }
      return;
    }
    if (activeView === 'summary') {
      if (refresh) renderList();
      if (summaryNeedsUpdate || !summaryView.childElementCount) renderSummary();
      const note = path && byId(`knowledge-${path}`);
      if (focus && note?.classList.contains('knowledge-note')) {
        revealKnowledgeNote(note);
        focusSection(note);
      }
      return;
    }

    const requested = route === 'record' ? allRecords.find((item) => encodeURIComponent(item.path) === path) : null;
    const nextScope = route === 'archive' || !!requested?.archived || (keepView && showingArchives);
    const scopeChanged = showingArchives !== nextScope;
    showingArchives = nextScope;
    if (scopeChanged || refresh) renderList();
    const available = showingArchives ? catalog.archivedRecords : catalog.records;
    const record = requested || available.find((item) => item.path === activeRecord?.path) || available[0];
    const recordChanged = record !== activeRecord;
    if (recordChanged || scopeChanged || !detail.childElementCount) {
      renderRecord(record, activeRecord);
      activeRecord = record;
      updateSelectedLink();
    }
    if (!focus) return;
    if (route === 'record') {
      const section = anchor && byId(anchor);
      if (section && detail.contains(section)) {
        focusSection(section);
        return;
      }
      const header = byId('active-record');
      if (previousView !== 'records' || matchMedia('(max-width: 46rem)').matches ||
          (recordChanged && header?.getBoundingClientRect().top < 0)) {
        focusSection(header);
      }
    }
  }

  function applySavedDocument(saved, state) {
    if (saved.companyPrivacy) data.companyPrivacy = saved.companyPrivacy;
    if (saved.kind === 'knowledge-category') applyRenamedKnowledgeCategory(saved, state);
    else if (saved.kind === 'project' || saved.kind === 'knowledge') applySavedTitledDocument(saved, state);
    else applySavedRecord(saved, state);
  }

  function applyRenamedKnowledgeCategory(saved, { scroll, focused }) {
    const targets = [false, true].map((archived) => {
      const before = knowledgeGroupId(saved.previousCategory, archived);
      const after = knowledgeGroupId(saved.category, archived);
      return { before, after, open: knowledgeGroupExpanded(byId(before)) || knowledgeGroupExpanded(byId(after)) };
    });
    const replacements = new Map(saved.notes.map((note) => [note.path, readTitledDocument(note, 'knowledge')]));
    knowledgeNotes = knowledgeNotes.map((note) => replacements.get(note.path) ?? note);
    summaryNeedsUpdate = true;
    if (activeView !== 'summary') return;
    syncRoute({ focus: false });
    let trigger;
    for (const { before, after, open } of targets) {
      const group = byId(after);
      if (group) setKnowledgeGroupExpanded(group, open);
      if (focused?.id === `rename-${before}`) trigger = byId(`rename-${after}`);
    }
    trigger?.focus({ preventScroll: true });
    window.scrollTo(scroll.left, scroll.top);
    trigger?.scrollIntoView({ block: 'nearest' });
  }

  function applySavedTitledDocument(saved, { hash, navigate, replaceRoute, scroll, focused }) {
    const isProject = saved.kind === 'project';
    const documents = isProject ? projects : knowledgeNotes;
    const view = isProject ? 'projects' : 'summary';
    const root = isProject ? projectsView : summaryView;
    const index = documents.findIndex((item) => item.path === (saved.previousPath ?? saved.path));
    const name = saved.path.split('/').at(-1).replace(/\.md$/i, '');
    const updated = readTitledDocument({ ...saved, name }, saved.kind);
    const movedCategory = !isProject && index !== -1 && documents[index].category !== updated.category;
    if (index === -1) documents.push(updated);
    else documents[index] = updated;
    if (isProject) projectsNeedUpdate = true;
    else summaryNeedsUpdate = true;

    if (navigate || (replaceRoute && activeView === view)) history.replaceState(null, '', hash);
    syncRoute({ focus: navigate, refresh: true });
    if (navigate || activeView !== view) return;
    const movedNote = movedCategory && byId(`knowledge-${encodeURIComponent(updated.path)}`);
    if (movedNote) revealKnowledgeNote(movedNote);
    if (focused && !focused.isConnected) {
      const key = focused.dataset.focusKey;
      const target = key && [...root.querySelectorAll('[data-focus-key]')].find((item) => item.dataset.focusKey === key);
      (target || byId(isProject ? 'add-project' : 'add-knowledge'))?.focus({ preventScroll: true });
    }
    if (movedNote) movedNote.scrollIntoView({ block: 'nearest' });
    else window.scrollTo(scroll.left, scroll.top);
  }

  function applySavedRecord(saved, { hash, navigate, replaceRoute, scroll, focused }) {
    const focusScope = summaryView.contains(focused) ? summaryView : detail;
    const inView = focusScope.contains(focused);
    const focusKey = inView ? focused.dataset.focusKey : '';
    const focusSectionId = inView ? focused.closest('.question[id], section[id]')?.id : '';
    const listLink = recordList.contains(focused) ? focused.getAttribute('href') : '';

    const name = saved.path.split('/').at(-1).replace(/\.md$/i, '');
    const updated = readRecord({ ...saved, name });
    const previousPath = saved.previousPath ?? saved.path;
    const index = allRecords.findIndex((record) => record.path === previousPath);
    if (index === -1) allRecords.push(updated);
    else allRecords[index] = updated;
    searchIndex.delete(previousPath);
    searchIndex.set(updated.path, searchText(updated));
    catalog = summarizeRecords(allRecords);
    summaryNeedsUpdate = true;
    renderMetrics();

    if (navigate || (activeView === 'records' && activeRecord?.path === previousPath && (replaceRoute || previousPath !== updated.path))) {
      const nextHash = hash.startsWith('#record/') ? recordLink(updated, hash.split('/')[2]) : hash;
      history.replaceState(null, '', nextHash);
    }
    syncRoute({ focus: navigate, refresh: true });
    if (navigate) return;

    if (focused && !focused.isConnected) {
      let target;
      if (focusKey) target = [...focusScope.querySelectorAll('[data-focus-key]')].find((item) => item.dataset.focusKey === focusKey);
      if (!target && focusSectionId) {
        const section = byId(focusSectionId);
        target = section?.tagName === 'DETAILS' ? section.querySelector('summary') : section;
      }
      if (!target && listLink) target = [...recordList.querySelectorAll('a')].find((item) => item.getAttribute('href') === listLink);
      target?.focus({ preventScroll: true });
    }
    window.scrollTo(scroll.left, scroll.top);
  }

  search.addEventListener('input', renderList);
  window.addEventListener('hashchange', syncRoute);
  updateTemplateDownload();
  renderMetrics();
  renderList();
  syncRoute();
})();
