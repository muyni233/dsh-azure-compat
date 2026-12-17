window.__ModuleLoader__.load({
  id: 'dsh-azure-compat',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const NS = 'azure-history-compat';
    const CARD = 'settings.models.provider-card';
    const CODEX_CARD = Symbol.for('dsh-codex-ua.provider-card');
    /* @inline-notice-definition */
    const styles = `
      .azure-compat-field { display: flex; flex-direction: column; gap: 6px; }
      .azure-compat-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .azure-compat-label { font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
      .azure-compat-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .azure-compat-error { color: var(--dsw-alias-state-error-primary); }
      .azure-compat-switch { position: relative; flex: none; box-sizing: border-box; width: 40px; height: 24px; padding: 4px; border: 0; border-radius: 12px; background: var(--dsw-alias-state-idle-primary); cursor: pointer; }
      .azure-compat-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
      .azure-compat-switch::after { content: ''; display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb); }
      .azure-compat-switch[aria-checked="true"]::after { transform: translateX(16px); }
      .azure-compat-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
      .azure-compat-switch:disabled { opacity: .4; cursor: default; }
      .azure-compat-receipt { padding: 2px 0; }
      .azure-compat-receipt-button { display: flex; align-items: center; width: 100%; height: calc(24px + var(--dsh-content-font-delta, 0px)); min-width: 0; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: none; color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font: inherit; text-align: left; cursor: pointer; }
      .azure-compat-receipt-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .azure-compat-receipt-leading { flex: none; display: inline-grid; place-items: center; width: calc(16px + var(--dsh-content-font-delta, 0px)); height: calc(16px + var(--dsh-content-font-delta, 0px)); margin-right: 6px; color: inherit; }
      .azure-compat-receipt-leading svg { width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); }
      .azure-compat-receipt-icon, .azure-compat-receipt-chevron { display: inline-flex; grid-area: 1 / 1; align-items: center; justify-content: center; }
      .azure-compat-receipt-chevron { opacity: 0; }
      .azure-compat-receipt-button:focus-visible .azure-compat-receipt-icon { opacity: 0; }
      .azure-compat-receipt-button:focus-visible .azure-compat-receipt-chevron { opacity: 1; }
      .azure-compat-receipt-title { flex: none; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); color: inherit; }
      .azure-compat-receipt-sep { flex: none; width: 2px; height: 2px; margin: 0 8px; border-radius: 1px; background: var(--dsw-alias-label-caption, var(--dsw-alias-label-secondary)); }
      .azure-compat-receipt-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; color: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); text-overflow: ellipsis; white-space: nowrap; }
      .azure-compat-receipt-body { padding: 4px 0 4px calc(22px + var(--dsh-content-font-delta, 0px)); color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(24px + var(--dsh-content-font-delta, 0px)); overflow-wrap: anywhere; }
      .azure-compat-receipt-body p { margin: 0; }
      .azure-compat-receipt-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
      @media (hover: hover) {
        .azure-compat-receipt-button:hover { color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-interactive-bg-hover); }
        .azure-compat-receipt-button:hover .azure-compat-receipt-icon { opacity: 0; }
        .azure-compat-receipt-button:hover .azure-compat-receipt-chevron { opacity: 1; }
      }
    `;

    // DSH ^0.3.0-rc.3's saved provider row renders ProviderEditor as a direct
    // child with two FoldSection elements (Models, Customized settings) and an
    // EditorFooter. Bind only to its native customized fold and footer; nested
    // model/extension controls are not an editor. The slot supplies the route ID.
    function observeEditor(anchor, callbacks) {
      const card = anchor?.closest(`[data-slot="${CARD}"]`)?.parentElement;
      const section = card?.parentElement?.parentElement;
      if (card?.tagName !== 'LI' || !section) return () => {};
      const mount = anchor.ownerDocument.createElement('div');
      mount.dataset.azureHistoryCompat = '';
      let current = null;
      let attempt = null;
      const locate = () => {
        const editors = [...card.querySelectorAll(':scope > div:not([data-slot])')].filter(el =>
          el.querySelectorAll(':scope > section[aria-label]').length === 2);
        if (editors.length !== 1) return null;
        const editor = editors[0];
        const customized = editor.querySelectorAll(':scope > section[aria-label]')[1];
        const toggle = customized?.querySelector(':scope > div > button[type="button"][aria-expanded][aria-controls]');
        const bodyId = toggle?.getAttribute('aria-controls');
        const body = bodyId ? customized.lastElementChild : null;
        if (!body || body.tagName !== 'DIV' || body.id !== bodyId) return null;
        const footer = editor.lastElementChild;
        const actions = footer?.tagName === 'DIV' ? footer.lastElementChild : null;
        const buttons = actions?.tagName === 'DIV' ? [...actions.children] : [];
        if (buttons.length !== 2 || buttons.some(button => !button.matches('button[type="button"]'))) return null;
        return { body, editor, cancel: buttons[0], apply: buttons[1] };
      };
      const scan = () => {
        if (!card.isConnected) return;
        const next = locate();
        if (current?.editor !== next?.editor) {
          const applied = current && !next && !card.contains(current.editor)
            && attempt?.editor === current.editor;
          const value = attempt?.value;
          attempt = null;
          if (current) {
            if (applied) callbacks.current.applied(value);
            else callbacks.current.discard();
          }
          current = next;
        } else if (attempt && current) {
          if (current.cancel.disabled) attempt.busy = true;
          else if (attempt.busy) attempt = null; // Failed native Apply keeps the draft.
        }
        if (next && mount.parentElement !== next.body) {
          next.body.appendChild(mount);
        } else if (!next) mount.remove();
        callbacks.current.seat(next ? mount : null, next?.cancel.disabled ?? false);
      };
      const click = event => {
        const button = event.target.closest?.('button');
        if (!current || !button) return;
        if (button === current.apply && !button.disabled) {
          attempt = { editor: current.editor, value: callbacks.current.capture(), busy: false };
        } else if (button === current.cancel) {
          attempt = null;
          callbacks.current.discard();
        } else if (!current.editor.contains(button)) {
          attempt = null; // Switching rows/add mode is not a successful Apply.
        }
      };
      const observer = new MutationObserver(scan);
      observer.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
      section.addEventListener('click', click, true);
      scan();
      return () => {
        attempt = null;
        observer.disconnect();
        section.removeEventListener('click', click, true);
        mount.remove();
      };
    }

    return {
      inject: ['slots', 'locale', 'configForms', 'uiConversation'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          en: {
            label: 'Azure cross-resource history compatibility',
            receiptTitle: 'Azure history normalized', receiptSummary: 'Local history unchanged',
            receiptCounts: 'Recorded requests: {requests}; reasoning items: {reasoning}; resource IDs: {ids}; encrypted fields: {encrypted}.',
            receiptHint: 'Counts sum cleanup operations in loaded records, not unique history items. This is not context compaction or a success guarantee.',
            hint: 'Azure history compatibility for this provider’s Responses requests; local history is unchanged.',
            warning: 'Omits encrypted reasoning replay.',
            loading: 'Loading…', unavailable: 'Settings unavailable.', readOnly: 'Settings are read-only.',
            saving: 'Saving Azure history compatibility…', createFirst: 'Save the new provider first, then edit it to enable compatibility.',
            failed: 'Provider settings were saved, but Azure history compatibility was not. The draft is retained; edit this provider and apply again.',
            collision: 'Another plugin owns the provider-card extension area. Disable the conflicting plugin to configure Azure compatibility here.',
          },
          zh: {
            label: 'Azure 跨资源历史兼容',
            receiptTitle: '已处理 Azure 跨资源历史', receiptSummary: '本地记录未改动',
            receiptCounts: '已记录请求 {requests} 次；剥离推理项 {reasoning} 次、资源 ID {ids} 次、加密字段 {encrypted} 次。',
            receiptHint: '统计当前已加载记录中的处理次数，重复历史可能多次计入；这不是上下文压缩，也不代表请求成功。',
            hint: '兼容此供应商的 Azure Responses 历史，不改本地记录。',
            warning: '会省略加密推理回放。',
            loading: '正在加载…', unavailable: '配置暂不可用。', readOnly: '当前配置只读。',
            saving: '正在保存 Azure 历史兼容设置…', createFirst: '新供应商请先保存，再编辑以开启兼容。',
            failed: '供应商设置已保存，但 Azure 历史兼容修改未保存。已保留草稿，请重新编辑此供应商后应用。',
            collision: '其他插件占用了供应商卡片扩展位。如需在此配置 Azure 兼容，请先停用冲突插件。',
          },
        }));
        const t = ctx.locale.bind(NS);
        const form = ctx.configForms.get(NS);
        const subscribe = listener => form.subscribe(listener);
        const snapshot = () => form.getSnapshot();
        const subscribeLocale = listener => ctx.locale.subscribe(listener);
        const localeSnapshot = () => ctx.locale.getSnapshot();

        function CleanupReceipt({ node }) {
          React.useSyncExternalStore(subscribeLocale, localeSnapshot);
          const [expanded, setExpanded] = React.useState(false);
          const id = React.useId();
          const data = node.data;
          const counts = t('receiptCounts', { requests: data.requests, reasoning: data.reasoningItems,
            ids: data.resourceIds, encrypted: data.encryptedFields });
          const glyph = paths => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1, 'aria-hidden': true }, ...paths.map((d, i) => h('path', { key: i, d })));
          return h('div', { className: 'azure-compat-receipt' },
            h('style', null, styles),
            h('button', { type: 'button', className: 'azure-compat-receipt-button',
              'aria-expanded': expanded, 'aria-controls': `${id}-details`, onClick: () => setExpanded(value => !value) },
              h('span', { className: 'azure-compat-receipt-leading', 'aria-hidden': true },
                h('span', { className: 'azure-compat-receipt-icon' }, glyph(['M3 4L7 8L3 12', 'M9 12H13'])),
                h('span', { className: 'azure-compat-receipt-chevron' }, glyph([expanded
                  ? 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6'
                  : 'M6 12L9.29289 8.70711C9.68342 8.31658 9.68342 7.68342 9.29289 7.29289L6 4']))),
              h('span', { className: 'azure-compat-receipt-title' }, t('receiptTitle')),
              h('span', { className: 'azure-compat-receipt-sep', 'aria-hidden': true }),
              h('span', { className: 'azure-compat-receipt-summary' }, t('receiptSummary'))),
            h('span', { role: 'status', className: 'azure-compat-receipt-sr' }, t('receiptTitle')),
            h('div', { id: `${id}-details`, hidden: !expanded, className: 'azure-compat-receipt-body' },
              h('p', null, counts), h('p', null, t('receiptHint'))));
        }
        ctx.effect(() => ctx.uiConversation.events.register(noticeDefinition));
        ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
          name: 'conversation.chat.node', key: NOTICE_KIND,
        }, CleanupReceipt));

        function ProviderSwitch({ provider, configured }) {
          const state = React.useSyncExternalStore(subscribe, snapshot);
          React.useSyncExternalStore(subscribeLocale, localeSnapshot);
          const [seat, setSeat] = React.useState({ body: null, busy: false });
          const [draft, setDraft] = React.useState(null);
          const [status, setStatus] = React.useState('');
          const anchor = React.useRef(null);
          const pending = React.useRef(false);
          const mounted = React.useRef(true);
          const callbacks = React.useRef({});
          const id = React.useId();
          const enabled = state.value?.providers?.[provider.provider] === true;
          const checked = draft?.enabled ?? enabled;
          const ready = state.status === 'ready';
          const disabled = !configured || !ready || !state.writable || seat.busy || status === 'saving';
          const message = !configured ? 'createFirst'
            : !ready ? state.status === 'loading' ? 'loading' : 'unavailable'
              : !state.writable ? 'readOnly' : '';

          async function persist(value) {
            if (!value || pending.current) return;
            pending.current = true;
            setStatus('saving');
            try {
              const saved = await form.mutate([
                { op: 'set', path: ['providers', provider.provider], value: value.enabled },
              ], value.revision);
              if (!saved) throw new Error('Settings write refused');
              if (mounted.current) { setDraft(null); setStatus(''); }
            } catch {
              if (mounted.current) {
                setDraft({ ...value, revision: form.getSnapshot().revision });
                setStatus('failed');
              }
            } finally { pending.current = false; }
          }
          callbacks.current = {
            capture: () => draft && draft.enabled !== enabled ? { ...draft } : null,
            applied: value => {
              if (value) void persist(value);
              else { setDraft(null); setStatus(''); }
            },
            discard: () => { if (!pending.current) { setDraft(null); setStatus(''); } },
            seat: (body, busy) => setSeat(current => current.body === body && current.busy === busy ? current : { body, busy }),
          };
          React.useLayoutEffect(() => {
            mounted.current = true;
            const dispose = observeEditor(anchor.current, callbacks);
            return () => { mounted.current = false; dispose(); };
          }, []);

          const field = h('div', { className: 'azure-compat-field' },
            h('div', { className: 'azure-compat-row' },
              h('label', { className: 'azure-compat-label', htmlFor: id }, t('label')),
              h('button', {
                id, type: 'button', role: 'switch', className: 'azure-compat-switch',
                'aria-checked': checked, 'aria-label': `${t('label')} · ${provider.displayName}`,
                'aria-describedby': `${id}-hint${checked ? ` ${id}-warning` : ''}`, disabled,
                onClick: () => {
                  if (disabled) return;
                  setDraft({ enabled: !checked, revision: draft?.revision ?? state.revision });
                  setStatus('');
                },
              })),
            h('p', { id: `${id}-hint`, className: 'azure-compat-note' }, t('hint')),
            checked && h('p', { id: `${id}-warning`, className: 'azure-compat-note' }, t('warning')),
            message && h('p', { role: 'status', className: 'azure-compat-note' }, t(message)));
          return h(React.Fragment, null,
            h('span', { ref: anchor, hidden: true }, h('style', null, styles)),
            seat.body && createPortal(field, seat.body),
            !configured && !seat.body && h('p', { role: 'status', className: 'azure-compat-note' }, t('createFirst')),
            (status === 'failed' || status === 'saving') && h('p', {
              role: status === 'failed' ? 'alert' : 'status',
              className: `azure-compat-note${status === 'failed' ? ' azure-compat-error' : ''}`,
            }, t(status)));
        }

        // This host seat is keyed, not additive. Compose only the Codex card
        // that explicitly opts in; leave any other winner under its own slot.
        // entries/subscribe/getVersion are public SlotRegistry source contracts
        // in the supported DSH 0.3.x release line; not React internals or private fields.
        const seatSubscribe = listener => ctx.slots.subscribe(CARD, listener);
        const seatVersion = () => ctx.slots.getVersion(CARD);
        const peers = () => ctx.slots.entries(CARD).filter(entry => entry.options.key === 'llm-pi-ai' && entry.component !== ProviderCard);
        const compatiblePeer = entry => !entry || (typeof entry.component === 'function'
          && entry.component[CODEX_CARD] === true && !entry.inject && !entry.store && !entry.locale
          && (!entry.children || Object.keys(entry.children).length === 0));
        function ProviderCard(props) {
          React.useSyncExternalStore(seatSubscribe, seatVersion);
          const peer = peers()[0];
          return h(React.Fragment, null,
            peer && compatiblePeer(peer) && h(peer.component, { ...props, key: 'existing-provider-extension' }),
            h(ProviderSwitch, { ...props, key: props.provider.provider }));
        }

        let collision = false;
        const warnings = new Set();
        const setCollision = value => {
          if (value === collision) return;
          collision = value;
          for (const listener of warnings) listener();
        };
        const warningSubscribe = listener => { warnings.add(listener); return () => warnings.delete(listener); };
        const warningSnapshot = () => collision;
        function CollisionNotice() {
          const visible = React.useSyncExternalStore(warningSubscribe, warningSnapshot);
          React.useSyncExternalStore(subscribeLocale, localeSnapshot);
          return visible ? h(React.Fragment, null, h('style', null, styles),
            h('p', { role: 'alert', className: 'azure-compat-note azure-compat-error' }, t('collision'))) : null;
        }

        ctx.effect(() => ctx.configForms.whileServed([NS], () => {
          const disposeCard = ctx.slots.inject(CARD, () => {
            let off;
            let priority;
            let stopped = false;
            const reconcile = () => {
              if (stopped) return;
              const peer = peers()[0];
              const compatible = compatiblePeer(peer);
              const wanted = Math.min(-10, (peer?.options.priority ?? 0) - 1);
              setCollision(!compatible);
              if (off && (!compatible || priority !== wanted)) { const dispose = off; off = undefined; dispose(); }
              if (compatible && !off) {
                priority = wanted;
                off = ctx.slots.register({ name: CARD, key: 'llm-pi-ai', priority }, ProviderCard);
              }
            };
            const unsubscribe = seatSubscribe(reconcile);
            reconcile();
            return () => { stopped = true; unsubscribe(); off?.(); setCollision(false); };
          });
          const disposeNotice = ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
            name: 'settings.models.footer', id: 'azure-history-compat-status', order: 40,
          }, CollisionNotice));
          return () => { disposeNotice(); disposeCard(); };
        }));
      },
    };
  },
});
