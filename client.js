window.__ModuleLoader__.load({
  id: 'dsh-subscription-quota',
  factory(require) {
    const React = require('react')
    const z = require('zod')
    const h = React.createElement
    const { useEffect, useRef, useState } = React
    const BUILD = 'v0.1.15'
    // The panel id keys both the left-menu row and the `main` body, so it must be unique per install.
    const PANEL_ID = 'subscription-quota'
    // The right-dock tab type; `sidebarRight.openTab` addresses the tab by this kind.
    const kind = 'subscription-quota'
    const PANEL_TITLE = '订阅用量'
    const packageName = 'dsh-subscription-quota'
    const methods = ['list', 'refresh', 'saveAccount', 'removeAccount', 'importAccount', 'probe', 'testAccount', 'saveSettings']
    const noArg = name => name === 'list' || name === 'probe'
    /**
     * The percentage a card leads with, honouring the plugin-wide 显示用量 switch.
     *
     * Providers report the remaining share; the consumed share is derived from it so both readings
     * come from one number and can never disagree. Returns undefined when the window carries no
     * ratio at all, which the callers render as a "no figure" state rather than as zero.
     */
    const shownPercent = (item, showUsed) => {
      const remaining = item?.remainingPercent
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return undefined
      const clamped = Math.max(0, Math.min(100, remaining))
      return showUsed ? 100 - clamped : clamped
    }
    // Sort labels in display order; the menu and the trigger tooltip both read this table.
    const SORT_LABELS = {
      default: '默认顺序', low: '剩余最少优先', high: '剩余最多优先', name: '按名称',
    }
    const providerNames = { glm: '智谱 GLM', minimax: 'MiniMax', kimi: 'Kimi Code', opencode: 'OpenCode Go', volcano: '火山方舟' }
    // arkcli exposes four subscription buckets; "auto" lets the CLI discover whichever are active.
    // The plan family is picked by hand: probing several products in turn made it unclear which
    // one a card was showing, and a wrong guess surfaced as "未订阅" instead of an obvious choice.
    const volcanoProducts = {
      'coding-plan': 'Coding Plan 个人版',
      'agent-plan': 'Agent Plan 个人版',
      'coding-plan-team': 'Coding Plan 团队版',
      'agent-plan-team': 'Agent Plan 团队版',
    }
    const providerHints = {
      glm: '填入智谱 Coding Plan 的 API Key（国内 bigmodel.cn 或国际 z.ai）。',
      minimax: '填入 M Plan 订阅 Key，不是普通按量 API Key。',
      kimi: '可留空直接复用本机 Kimi Code 登录态，或粘贴访问令牌；插件不会刷新令牌。',
      opencode: '填入 OpenCode Go 的 API Key（opencode.ai 控制台获取）；查询 rolling / weekly / monthly 三个配额窗口。',
      volcano: '填火山引擎 Access Key（不是方舟推理 API Key），或改用本机 arkcli 登录态。',
    }
    // Theme tokens are inherited from `body`; each fallback keeps the control readable if a token is renamed.
    /**
     * Surface palette.
     *
     * The requested light values (#f5f6f8 canvas, #ffffff card, #e5e7eb outline, #edf0f4 separators)
     * are expressed as mixes against the label color -- the one channel the host flips between themes.
     * That reproduces the light design exactly and keeps the same hierarchy in dark mode, where
     * hardcoded light greys would glare.
     */
    const INK = 'var(--dsw-alias-label-primary, #18181b)'
    const ON_INK = 'var(--dsw-alias-bg-base, #ffffff)'
    const mix = percent => `color-mix(in srgb, ${INK} ${percent}%, var(--dsw-alias-bg-base, #ffffff))`
    const C = {
      text: INK,
      // Every surface, border and label comes from the host's own alias tokens, so the panel follows
      // the active theme instead of approximating it with hand-mixed alphas.
      sub: 'var(--dsw-alias-label-secondary, #5b6470)',
      tertiary: 'var(--dsw-alias-label-tertiary, #8a929c)',
      canvas: mix(4),
      card: 'var(--dsw-alias-bg-layer-1, #ffffff)',
      // --bg-subtle: segmented track and metric chips
      subtle: 'var(--dsw-alias-interactive-bg-hover, rgba(24,24,27,0.06))',
      // soft separators, the card outline, and the strongest one for focus
      borderSoft: 'var(--dsw-alias-border-l1, rgba(24,24,27,0.07))',
      border: 'var(--dsw-alias-border-l3, rgba(24,24,27,0.16))',
      border2: 'var(--dsw-alias-border-l4, rgba(24,24,27,0.22))',
      shadowSoft: 'var(--dsw-elevation-soft, 0 1px 3px rgba(16,24,40,0.12))',
      // --ink-solid: solid dark control on light, solid light control on dark, text always inverted
      ink: INK,
      onInk: ON_INK,
      live: '#22c55e',
      idle: 'var(--dsw-alias-state-idle-primary, #9aa4b2)',
      radiusSm: 'var(--dsw-radius-sm, 8px)',
      radiusMd: 'var(--dsw-radius-md, 12px)',
      danger: 'var(--dsw-alias-state-error-primary, #d1242f)',
      warn: 'var(--dsw-alias-state-warn-primary, #9a6700)',
      ok: 'var(--dsw-alias-state-success-primary, #1a7f37)',
    }
    /** Headroom fill: cobalt when ample, violet mid, amber when tightening. */
    /**
     * Hover handlers for a bare <button> trigger.
     *
     * The popup triggers cannot use `Button` (it owns the caption layout), so they had no hover at
     * all — the sort and settings controls were the only clickable things in the panel that stayed
     * inert under the pointer. This applies the same interactive fill the host uses.
     *
     * @param base - the trigger's resting background, restored on leave.
     * @param disabled - suppress the response while the control cannot act.
     * @returns the pointer handlers to spread onto the button.
     */
    const hoverFor = (base, disabled = false) => ({
      onMouseEnter: event => { if (!disabled) event.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover, rgba(24,24,27,0.06))' },
      onMouseLeave: event => { if (!disabled) event.currentTarget.style.background = base },
    })
    const fillFor = percent => {
      if (percent === undefined || percent >= 70) return 'linear-gradient(90deg, #2563eb, #3b82f6)'
      if (percent >= 45) return 'linear-gradient(90deg, #7c3aed, #8b5cf6)'
      return 'linear-gradient(90deg, #d97706, #f59e0b)'
    }
    /** Unused track: a barely-there diagonal hatch built from the theme separator tint. */
    const HATCH = `repeating-linear-gradient(-45deg, ${C.borderSoft} 0 3px, transparent 3px 7px)`

    const S = {
      root: { color: C.text, fontSize: 12, lineHeight: 1.45, padding: '10px 10px 16px', display: 'flex', flexDirection: 'column', gap: 8, flex: '1 1 auto', minHeight: 0, height: '100%', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box', background: C.canvas },
      // `flexShrink: 0` is load-bearing, not decoration. The panel root is a fixed-height column flex,
      // and CSS Flexbox §4.5 gives a flex item a content-based minimum size *only while its overflow is
      // visible*. Clipping the header (a v54 change) therefore dropped its automatic min-height to 0,
      // making it the one item the tall card list could crush — the whole row collapsed and the filter
      // strip disappeared. Pinning the shrink factor keeps the row at its content height; the clipping
      // is not needed, because `filterRow` already clips what would overlap the toolbar.
      header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'nowrap', flexShrink: 0, minWidth: 0 },
      title: { fontSize: 13, fontWeight: 600, margin: 0, color: C.text, letterSpacing: '-0.01em' },
      card: { background: C.card, border: `1px solid ${C.border}`, borderRadius: C.radiusMd, padding: '9px 10px 8px', display: 'flex', flexDirection: 'column', gap: 7, boxShadow: C.shadowSoft },
      // The card header's status dot. It had been referenced as `S.dot` while only ever defined in
      // the colour table, so the span it styles got a colour and no size: nothing rendered, and the
      // only visible dot was the redundant one on the filter tabs.
      dot: { width: 7, height: 7, borderRadius: 999, flex: '0 0 auto', display: 'inline-block' },
      cardTitle: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
      name: { fontWeight: 600, fontSize: 13, color: C.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      pool: { display: 'flex', flexDirection: 'column', gap: 3 },
      poolLabel: { fontSize: 12, color: C.sub },
      rowTop: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
      percent: { fontVariantNumeric: 'tabular-nums', fontWeight: 600 },
      meta: { color: C.sub, fontSize: 11, display: 'flex', justifyContent: 'space-between', gap: 8, fontVariantNumeric: 'tabular-nums' },
      error: { color: C.danger, fontSize: 12, overflowWrap: 'anywhere' },
      ok: { color: C.ok, fontSize: 12 },
      stale: { color: C.warn, fontSize: 12 },
      empty: { padding: '22px 14px', textAlign: 'center', border: `1px dashed ${C.border}`, borderRadius: C.radiusMd, color: C.sub, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center', background: C.card },
      form: { display: 'flex', flexDirection: 'column', gap: 10 },
      field: { display: 'flex', flexDirection: 'column', gap: 5, color: C.sub },
      help: { fontSize: 12, color: C.sub, margin: 0 },
      // Matches the host's Input: 32px tall, radius-md, border-l4 on bg-layer-1, 14px text, and the
      // business-primary border on focus. A field that dropped to 12px text on an 8px radius read as
      // a different control family from every other input in DSH.
      input: { boxSizing: 'border-box', width: '100%', minHeight: 32, padding: '0 8px', borderRadius: 8, border: `1px solid ${C.border2}`, background: C.card, color: C.text, font: 'inherit', fontSize: 12, lineHeight: '20px', outline: 'none', transition: 'border-color 120ms ease' },
      // A disabled control kept the browser's own disabled chrome, which washes the outline out and
      // made the locked provider field look unlike the fields beside it. Hold the same border and
      // express "locked" through the fill only.
      // A native select repaints itself while focused or open, and with `appearance: none` it drops
      // the stroke it used to draw — that is why the outline "vanished" on click. The frame now lives
      // on a wrapper, the same shape the official input uses: the control inside is transparent and
      // borderless, so its own chrome can never take the outline away.
      // The shell is the visible control, exactly like the host Input wrapper; it owns the radius.
      // The trigger is a real button, so the frame cannot be taken away by a native control repainting
      // itself — which is exactly what made the old <select> lose its outline on click.
      dropdownWrap: { position: 'relative', flex: '1 1 auto', minWidth: 0 },
      dropdownTrigger: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, boxSizing: 'border-box', width: '100%', minHeight: 32, padding: '0 6px 0 8px', border: `1px solid ${C.border2}`, borderRadius: 8, background: C.card, color: C.text, font: 'inherit', fontSize: 12, lineHeight: '20px', textAlign: 'left', cursor: 'pointer', outline: 'none', transition: 'border-color 120ms ease' },
      dropdownTriggerLocked: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, boxSizing: 'border-box', width: '100%', minHeight: 32, padding: '0 6px 0 8px', border: `1px solid ${C.border2}`, borderRadius: 8, background: C.subtle, color: C.sub, font: 'inherit', fontSize: 12, lineHeight: '20px', textAlign: 'left', cursor: 'not-allowed', outline: 'none' },
      dropdownText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
      // Menu.module.css `.list.compactList`: 4px pad, radius-md card, the prominent elevation, rows of
      // 24px with 2px 6px padding on radius-sm and 11px/17px text.
      dropdownList: { position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 100, boxSizing: 'border-box', minWidth: '100%', maxWidth: 240, maxHeight: 220, overflowY: 'auto', padding: 4, display: 'flex', flexDirection: 'column', gap: 0, border: 'none', borderRadius: 12, background: C.card, boxShadow: 'var(--dsw-elevation-prominent, 0 8px 24px rgba(16,24,40,0.18))' },
      dropdownItem: { display: 'flex', alignItems: 'center', gap: 5, width: '100%', minHeight: 24, padding: '2px 6px', border: 'none', borderRadius: 8, background: 'transparent', color: C.text, font: 'inherit', fontSize: 11, lineHeight: '17px', textAlign: 'left', cursor: 'pointer', whiteSpace: 'nowrap', outline: 'none' },
      // A group label inside a popup menu: the sort and display choices live in one panel now, and an
      // unlabelled mixed list would not say which half a row belongs to.
      menuSection: { padding: '4px 6px 2px', fontSize: 10, letterSpacing: '0.04em', textTransform: 'uppercase', color: C.sub },
      menuTick: { color: C.ok, flex: '0 0 auto', display: 'inline-flex' },
      // The measured popup: same chrome as `dropdownList`, but positioned against the viewport so the
      // header's `overflow: hidden` cannot clip it. `maxHeight` is kept so a long list still scrolls.
      dropList: { position: 'fixed', zIndex: 1000, boxSizing: 'border-box', maxHeight: 220, overflowY: 'auto', padding: 4, display: 'flex', flexDirection: 'column', gap: 0, border: 'none', borderRadius: 12, background: C.card, boxShadow: 'var(--dsw-elevation-prominent, 0 8px 24px rgba(16,24,40,0.18))' },
      // The caret is ours now that the native one is suppressed.
      caret: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, flex: '0 0 auto', color: C.sub, pointerEvents: 'none' },
      importRow: { display: 'flex', alignItems: 'center', gap: 8, borderTop: `1px solid ${C.borderSoft}`, padding: '9px 0' },
      importText: { flex: 1, minWidth: 0 },
      inline: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' },
      // The header toolbar stays on one line: `nowrap` plus a shrinkable sort control. Wrapping here
      // pushed the whole toolbar to a second row as soon as the dock narrowed.
      // The toolbar is what gives way: it shrinks to nothing (min 0) before the filter strip loses any
      // width, and the header clips whatever is left over. Collapsing the dock can therefore never
      // empty the strip — the worst outcome is losing the buttons on the right.
      headerTools: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'nowrap', justifyContent: 'flex-end', marginLeft: 'auto', flex: '0 1 auto', minWidth: 0, overflow: 'hidden' },
      // The filter strip shares the header row with the toolbar. It takes the free space and shrinks;
      // when its segments no longer fit it scrolls sideways between the two arrow buttons instead of
      // wrapping onto a row of its own.
      // The strip fills the row and the arrows float over its edges. Laying the arrows out inline
      // made their appearance change the strip's width, which flipped the overflow test back and
      // forth: the arrows flickered and the strip jumped (the reported scrolling trouble).
      // `overflow: hidden` is what stops the right arrow from being drawn over the toolbar. The arrows
      // cannot shrink (`flex: 0 0 auto`) while the row itself can (`minWidth: 0`), so without a clip the
      // content overflows its own box and paints on top of the neighbouring group — which is exactly how
      // the arrow ended up hidden behind the fold button. Basis 0 keeps the row from claiming its full
      // content width, so it yields space to the toolbar instead of being squeezed past its content.
      // The strip has priority over the toolbar: `basis auto` (not 0) means it keeps claiming its
      // content width, so it is never squeezed to nothing — a zero-basis row could collapse to the
      // point where the whole bar disappeared. The toolbar gives way instead (see headerTools).
      // The display switch sits on its own thin row under the header and hugs the right edge: it is
      // the first thing above the cards, so it never needs a scroll to reach, and it costs the header
      // toolbar no width — that row is already the first thing to be clipped on a narrow dock.
      viewRow: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6, marginTop: -2 },
      viewHint: { fontSize: 11, color: C.sub },
      filterRow: { display: 'flex', alignItems: 'center', gap: 2, flex: '1 1 auto', minWidth: 0, overflow: 'hidden' },
      // `overflow: hidden` still scrolls programmatically, so the arrows work without a scrollbar
      // taking a row of height — and the panel cannot draw a stylesheet to hide one anyway.
      // A floor of its own: even fully squeezed, a sliver of the strip stays on screen instead of a
      // blank bar. The arrows may then be clipped by the row, which is the acceptable trade.
      tabsScroller: { display: 'flex', flex: '1 1 auto', minWidth: 40, overflowX: 'hidden', overflowY: 'hidden', scrollBehavior: 'smooth' },
      // The arrows take their own space in the row. Overlaying them (the previous attempt) left the
      // right arrow sitting under the toolbar once the strip was squeezed at a collapsed width.
      scrollArrow: { display: 'flex', alignItems: 'center', flex: '0 0 auto' },
      secretRow: { display: 'flex', gap: 6, alignItems: 'center' },
      secretInput: { flex: '1 1 auto', minWidth: 0, width: 'auto' },
      loadingBox: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '28px 12px', color: C.sub },
      // Segmented control: a subtle track holding square-dot segments.
      // A segmented track, the shape DSH uses for its own 对话/工作 switch: the selected segment is the
      // one raised part — a light pill carrying the soft elevation shadow — and every unselected
      // segment sits flat on the track. A solid-ink selection instead read as one dark blob with the
      // track, which is what made the tabs look merged together.
      pills: { display: 'inline-flex', gap: 2, flexWrap: 'nowrap', alignItems: 'center', padding: 3, background: C.subtle, borderRadius: 999, alignSelf: 'center', flex: '0 0 auto' },
      pill: { display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, padding: '0 10px', borderRadius: 999, border: 'none', background: 'transparent', color: C.sub, font: 'inherit', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap', boxShadow: 'none', transition: 'background-color 120ms ease, color 120ms ease, box-shadow 120ms ease', flex: '0 0 auto' },
      pillOn: { background: C.card, color: C.text, fontWeight: 600, fontVariantNumeric: 'tabular-nums', boxShadow: C.shadowSoft },
      pillDot: { width: 6, height: 6, borderRadius: 2, flex: '0 0 auto', display: 'inline-block' },
      // One unbroken row for the card-head controls. `S.inline` wraps, which pushed the trailing
      // buttons onto a second line once the timestamp and refresh joined them. The timestamp is the
      // only shrinkable item, so the row yields there instead of wrapping.
      headTools: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap', flex: '0 1 auto', minWidth: 0 },
      // The timestamp gives way before any button does, so the card-head controls always fit.
      headTime: { fontSize: 11, color: C.sub, whiteSpace: 'nowrap', overflow: 'hidden',
        textOverflow: 'ellipsis', flex: '1 1 auto', minWidth: 0 },
      cardHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
      headL: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 },
      nameRow: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
      // Telemetry chip, mirroring the reference page's "actual 100.5k / output 964" pills.
      chip: { display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 6px', borderRadius: 6, background: C.subtle, border: `1px solid ${C.borderSoft}`, color: C.sub, fontSize: 11, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
      badge: { display: 'inline-flex', alignItems: 'center', padding: '0 6px', borderRadius: 6, border: `1px solid ${C.border}`, color: C.sub, fontSize: 11, fontWeight: 500, whiteSpace: 'nowrap' },
      secHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderTop: `1px solid ${C.borderSoft}`, paddingTop: 6 },
      secTitle: { fontWeight: 600, fontSize: 12, color: C.text },
      secLead: { display: 'flex', alignItems: 'baseline', gap: 8, flex: '1 1 auto', minWidth: 0 },
      secTrail: { display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: 8, marginLeft: 'auto', minWidth: 0, flexWrap: 'wrap' },
      win: { display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0' },
      bar: { position: 'relative', height: 7, background: HATCH, borderRadius: 99, overflow: 'hidden' },
      metaInline: { fontSize: 11, color: C.sub, textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
      foot: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, borderTop: `1px solid ${C.borderSoft}`, paddingTop: 6 },
      advanced: { display: 'flex', flexDirection: 'column', gap: 6 },
      previewBox: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 9px', background: C.subtle, border: `1px solid ${C.borderSoft}`, borderRadius: 8 },
      previewWin: { display: 'flex', flexDirection: 'column', gap: 3, paddingTop: 5, borderTop: `1px dashed ${C.borderSoft}` },
      rawBox: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 },
      debugBox: { display: 'flex', flexDirection: 'column', gap: 5, padding: '7px 8px', background: C.subtle, border: `1px solid ${C.borderSoft}`, borderRadius: 8 },
      rawPre: { margin: 0, padding: '7px 8px', maxHeight: 220, overflow: 'auto', background: C.canvas, border: `1px solid ${C.borderSoft}`, borderRadius: 6, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', color: C.text },
      detail: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', marginTop: 2, background: C.subtle, border: `1px solid ${C.borderSoft}`, borderRadius: 8 },
      btnBusy: { display: 'inline-flex', alignItems: 'center', gap: 5, lineHeight: 1 },
      sortSelect: {
        font: 'inherit', fontSize: 12, height: 28, padding: '0 8px', borderRadius: 8,
        border: `1px solid ${C.border}`, background: C.card, color: C.text, cursor: 'pointer',
      },
      foldSummary: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '1px 0 2px' },
      foldValue: { fontWeight: 600, fontVariantNumeric: 'tabular-nums' },
      link: { color: C.text, textDecoration: 'underline', textUnderlineOffset: 2, cursor: 'pointer' },
      detailRow: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, fontSize: 11 },
      detailKey: { color: C.sub, whiteSpace: 'nowrap' },
      detailVal: { color: C.text, fontVariantNumeric: 'tabular-nums', textAlign: 'right', overflowWrap: 'anywhere' },
      debug: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: `1px solid ${C.borderSoft}`, paddingTop: 8 },
      debugHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
      pre: { margin: 0, padding: 8, maxHeight: 260, overflow: 'auto', background: C.subtle, border: `1px solid ${C.borderSoft}`, borderRadius: 8, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 11, lineHeight: 1.45, color: C.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word', tabSize: 2 },
    }

    /** Stroke icons drawn inline so they inherit the surrounding text color in either theme. */
    const ICONS = {
      // Pencil: the edit affordance.
      edit: 'M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4.5 16.5 4 20Z',
      // Wrench: advanced actions inside the form.
      tune: 'M4 8h10M18 8h2M4 16h4M12 16h8M14 5v6M8 13v6',
      // Settings: the product's own gear, copied from @deepseek-ai/dsh-client-ui-primitives
      // (`dsw-icon-settings-outline-regular`). It is a 16px glyph with a 1px stroke, so it is drawn in
      // its native box and stroke instead of the 24px grid the other icons here use — a hand-drawn
      // cog at 24px read as a sun, and matching the host is the point.
      settings: {
        viewBox: '.5 .5 15 15', strokeWidth: 1, box: 16,
        paths: [
          'M8 9.75012C8.9665 9.75012 9.75 8.96662 9.75 8.00012C9.75 7.03362 8.9665 6.25012 8 6.25012C7.0335 6.25012 6.25 7.03362 6.25 8.00012C6.25 8.96662 7.0335 9.75012 8 9.75012Z',
          'M13.0107 7.79377C12.9505 7.89401 12.9205 7.94413 12.9205 7.99951C12.9205 8.0549 12.9505 8.10502 13.0106 8.20528L13.9849 9.83006C14.045 9.93029 14.0751 9.9804 14.0751 10.0358C14.0751 10.0911 14.045 10.1413 13.9849 10.2415L13.0037 11.8777C12.9468 11.9726 12.9184 12.0201 12.8725 12.0461C12.8267 12.072 12.7713 12.072 12.6607 12.072H10.6704C10.5598 12.072 10.5045 12.072 10.4586 12.098C10.4128 12.1239 10.3843 12.1714 10.3274 12.2662L9.33825 13.9142C9.28133 14.009 9.25287 14.0564 9.20703 14.0823C9.16118 14.1083 9.10588 14.1083 8.99529 14.1083H7.00486C6.89426 14.1083 6.83896 14.1083 6.79312 14.0823C6.74727 14.0564 6.71881 14.009 6.6619 13.9142L5.67273 12.2662C5.61581 12.1714 5.58735 12.1239 5.54151 12.098C5.49566 12.072 5.44036 12.072 5.32977 12.072H3.33945C3.2288 12.072 3.17347 12.072 3.12761 12.0461C3.08176 12.0201 3.0533 11.9726 2.9964 11.8777L2.0152 10.2415C1.9551 10.1413 1.92505 10.0911 1.92505 10.0358C1.92505 9.9804 1.9551 9.93029 2.0152 9.83006L2.98951 8.20528C3.04963 8.10502 3.07969 8.0549 3.07969 7.99951C3.07968 7.94413 3.04961 7.89401 2.98946 7.79377L2.01529 6.17011C1.95514 6.06987 1.92507 6.01975 1.92507 5.96437C1.92506 5.90899 1.95512 5.85886 2.01524 5.7586L2.9964 4.1224C3.0533 4.0275 3.08176 3.98005 3.12761 3.95408C3.17347 3.92811 3.2288 3.92811 3.33945 3.92811H5.32977C5.44036 3.92811 5.49566 3.92811 5.54151 3.90216C5.58735 3.87621 5.61581 3.82879 5.67273 3.73397L6.6619 2.08599C6.71881 1.99116 6.74727 1.94375 6.79312 1.9178C6.83896 1.89185 6.89426 1.89185 7.00486 1.89185H8.99529C9.10588 1.89185 9.16118 1.89185 9.20703 1.9178C9.25287 1.94375 9.28133 1.99116 9.33825 2.08599L10.3274 3.73397C10.3843 3.82879 10.4128 3.87621 10.4586 3.90216C10.5045 3.92811 10.5598 3.92811 10.6704 3.92811H12.6607C12.7713 3.92811 12.8267 3.92811 12.8725 3.95408C12.9184 3.98005 12.9468 4.0275 13.0037 4.1224L13.9849 5.7586C14.045 5.85886 14.0751 5.90899 14.0751 5.96437C14.0751 6.01975 14.045 6.06987 13.9849 6.17011L13.0107 7.79377Z',
        ],
      },
      // Plus: the add affordance in the toolbar.
      plus: 'M12 5v14M5 12h14',
      // Chevrons: one card's fold state.
      down: 'M6 9l6 6 6-6',
      right: 'M9 6l6 6-6 6',
      left: 'M15 6l-6 6 6 6',
      // Sort: three bars of descending length, the conventional ordering mark.
      sort: 'M4 7h12M4 12h8M4 17h4',
      // Check: marks the chosen row in a list whose trigger shows no text.
      check: 'M20 6 9 17l-5-5',
      // Fold all: arrows closing in / opening out.
      fold: 'M8 9l4-4 4 4M8 15l4 4 4-4',
      unfold: 'M8 5l4 4 4-4M8 19l4-4 4 4',
    }
    /**
     * The left-menu row's `main` entry. A panel row always selects its main panel, so this body
     * exists to bounce straight back into the docked tab.
     *
     * The order is not cosmetic: `sidebarRight.openTab` names its target Session only while the
     * Conversation fills the main column, so with this page selected the dock refuses with
     * `sidebarRight: no session surface is mounted`. Handing the column back first republishes that
     * Session synchronously — before React renders the switch — and the dock then accepts the tab.
     *
     * "Back" means `selectPanel(null)`, not `selectPanel('conversation')`: the dock publishes its
     * on-screen Session only when `activePanelId === null`, and naming the conversation panel would
     * leave it set to a string.
     */
    function QuotaLauncher({ openDock, goBack }) {
      const [failure, setFailure] = useState('')
      useEffect(() => {
        const attempt = retries => {
          try { goBack(); openDock(); setFailure(''); return } catch (error) {
            if (retries > 0) { setTimeout(() => attempt(retries - 1), 50); return }
            setFailure(String(error?.message || error))
          }
        }
        attempt(4)
      }, [])
      if (failure) {
        return h('div', { style: S.loadingBox },
          h('div', null, '右侧面板没能自动打开。'),
          h('div', { style: S.help }, failure),
          Button({ label: '在右侧打开', onClick: () => { try { goBack(); openDock(); setFailure('') } catch (error) { setFailure(String(error?.message || error)) } } }, '在右侧打开'))
      }
      return h('div', { style: S.loadingBox },
        h(Spinner, { size: 20, label: '正在右侧打开' }),
        h('div', null, '正在右侧打开…'))
    }

    /** The dock chip's live label; the chip already names the panel, so the body carries no h1. */
    function TabTitle() { return h('span', null, PANEL_TITLE) }

    /** Left-menu glyph: bars, sized by the menu row rather than fixed. */
    function QuotaIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto' },
      }, h('path', { d: 'M5 19v-7M12 19V5M19 19v-4' }))
    }

    function Icon({ name, size = 13 }) {
      // Most glyphs here are single 24px paths. A few are adopted from the product's own icon set, which
      // ships a different artboard, stroke weight, and path count; those declare their geometry inline
      // so the drawn shape matches the host instead of being re-approximated on the 24px grid.
      const spec = ICONS[name]
      const custom = spec && typeof spec === 'object'
      const paths = custom ? spec.paths : [spec]
      const box = custom ? spec.box : 24
      const rendered = custom && spec.box ? Math.round(size * (spec.box / 24)) : size
      return h('svg', {
        width: rendered, height: rendered,
        viewBox: custom ? spec.viewBox : '0 0 24 24',
        fill: 'none', stroke: 'currentColor',
        strokeWidth: custom ? spec.strokeWidth : 1.8,
        strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block', flex: '0 0 auto' },
      // Spread the paths: the renderer takes variadic children, and a single array child would nest
      // them one level deeper than a real <svg> does.
      }, ...paths.map((d, index) => h('path', { key: index, d, vectorEffect: 'non-scaling-stroke' })))
    }
    /**
     * Indeterminate progress ring for a first load whose duration is not measurable.
     * The animation lives on an SVG attribute so no stylesheet or keyframe injection is needed,
     * and prefers-reduced-motion callers degrade to a static ring.
     */
    function Spinner({ size = 22, label = '正在加载', tone = C.text, track = C.borderSoft }) {
      const stroke = 2.4
      const radius = (size - stroke) / 2
      const circumference = 2 * Math.PI * radius
      return h('svg', {
        width: size, height: size, viewBox: `0 0 ${size} ${size}`,
        role: 'status', 'aria-label': label,
        style: { display: 'block' },
      },
        // The rotation must target an inner group: a transform on the root <svg> is resolved in CSS
        // pixels of the element box, so `rotate(0 12 12)` orbits a 13px icon around its corner
        // instead of spinning it in place. Inside a <g> the angle is in viewBox units.
        h('g', null,
          track && h('circle', { cx: size / 2, cy: size / 2, r: radius, fill: 'none', stroke: track, strokeWidth: stroke }),
          h('circle', {
            cx: size / 2, cy: size / 2, r: radius, fill: 'none',
            stroke: tone, strokeWidth: stroke, strokeLinecap: 'round',
            strokeDasharray: `${circumference * 0.28} ${circumference}`,
          }),
          h('animateTransform', {
            attributeName: 'transform', type: 'rotate',
            from: `0 ${size / 2} ${size / 2}`, to: `360 ${size / 2} ${size / 2}`,
            dur: '0.9s', repeatCount: 'indefinite',
          })),
      )
    }
    // Called as Button(props, text): the trailing argument carries the visible caption.
    function Button(props, child) {
      const { label, primary = false, compact = false, disabled = false, onClick, type = 'button', children } = props
      // `iconOnly` keeps the accessible name on aria-label while the visible caption is the glyph.
      // Primary is the solid --ink-solid control from the reference page: dark on light, light on
      // dark, with the inverted text color, so contrast is guaranteed in both themes.
      // Sizes and radius follow the host's own button: 36px tall (compact 28px) on radius-sm, with
      // 14/12px text. Hover is the host's interactive fill, not an outline — the previous version
      // tinted the border, which read as "selected".
      const base = {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
        height: compact ? 26 : 30, padding: compact ? '0 9px' : '0 12px',
        borderRadius: 8,
        ...(props.iconOnly ? { padding: compact ? '0 6px' : '0 10px', gap: 0 } : {}),
        border: primary ? '1px solid transparent' : `1px solid ${C.border}`,
        background: primary ? 'var(--dsw-alias-button-primary-fill, ' + C.ink + ')' : C.card,
        color: primary ? 'var(--dsw-alias-label-primary-foreground, ' + C.onInk + ')' : C.text,
        fontWeight: 500, font: 'inherit', fontSize: compact ? 11 : 12,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.45 : 1, whiteSpace: 'nowrap',
        transition: 'background-color 120ms ease, border-color 120ms ease',
      }
      const hoverFill = primary
        ? 'var(--dsw-alias-button-primary-hover, ' + C.ink + ')'
        : 'var(--dsw-alias-interactive-bg-hover, rgba(24,24,27,0.06))'
      return h('button', {
        type, title: label, 'aria-label': label, disabled, onClick,
        style: base,
        onMouseEnter: event => { if (!disabled) event.currentTarget.style.background = hoverFill },
        onMouseLeave: event => { if (!disabled) event.currentTarget.style.background = base.background },
      }, children ?? child ?? null)
    }
    function createTypertRemoteInfo(spec) {
      return {
        package: spec.package,
        get descriptors() {
          return Object.entries(spec.methods).map(([endpoint, definition]) => {
            const split = endpoint.indexOf('/')
            return {
              ...definition,
              id: `${spec.package}#${endpoint}`,
              namespace: endpoint.slice(0, split),
              method: endpoint.slice(split + 1),
              parameters: definition.parameters.map(parameter => ({ ...parameter, wire: parameter.name })),
            }
          })
        },
      }
    }
    /**
     * Drop every `undefined` value, recursively, before anything is sent.
     *
     * The gateway's boundary check asserts each argument is JSON-safe and rejects `undefined` outright
     * ("undefined is not JSON-safe"), while a JSON round trip would have silently dropped the key. The
     * form built `credentialRef: undefined` for plugin-owned accounts, so the whole save was refused
     * with the opaque "failed boundary validation" — the field name and reason never reach the UI.
     */
    const jsonSafe = value => {
      if (Array.isArray(value)) return value.map(jsonSafe)
      if (value === null || typeof value !== 'object') return value
      const out = {}
      for (const [key, item] of Object.entries(value)) if (item !== undefined) out[key] = jsonSafe(item)
      return out
    }
    const advice = code => ({
      unauthorized: 'Key 无效或不是 Coding Plan 订阅 Key，请到供应商控制台确认套餐与 Key。',
      'missing-credential': '这个账号还没有可用凭据，请编辑并填入 Key（Kimi/火山可先检测本机登录态）。',
      'not-subscribed': '当前身份没有该套餐订阅，或 arkcli 未登录正确账号。',
      'missing-cli': '本机没有 arkcli，请安装后执行 arkcli auth login volc-sso。',
      'cli-error': 'arkcli 执行失败，请确认已登录且账号有个人版 Coding Plan。',
      'invalid-response': '接口结构可能已变化，原始返回仍在，请反馈该错误。',
      'rate-limited': '供应商限流，稍后重试即可。',
      'timeout': '请求超时，可能是网络或代理问题。',
    }[code] || '可先点刷新重试；持续失败请提供该错误文字。')
    /**
     * A transport-level 404 is not a provider problem. The gateway answers only the endpoints the
     * typert registry holds, and the typert loader caches a package's imported manifest for the
     * lifetime of the host process ("plugin-set changes take effect on restart"). So a 404 on a
     * method this build knows means the host still runs the previous manifest: refreshing cannot
     * help, only a restart can. Say so, with the command, instead of the generic retry line.
     */
    const staleHostHint = message => {
      const text = String(message ?? '')
      if (/\bHTTP 404\b/.test(text)) {
        return '宿主还没有这个方法的路由：插件更新后，宿主仍缓存着旧的方法表（按包名缓存，重启才失效）。请重启 DSH 后刷新页面。'
      }
      if (/failed boundary validation/.test(text)) {
        return '请求被宿主的校验拒绝。插件新增过供应商或字段后，宿主仍缓着重启前的方法表——必须重启 DSH 后重试（只刷新页面或禁用再启用都不够）；否则检查表单取值（如刷新间隔需在 1–1440 之间）。'
      }
      return undefined
    }
    const adviceFor = (error, message) => staleHostHint(message) || advice(error?.code)
    const TIME = new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
    const formatTime = value => {
      if (!value) return ''
      const date = new Date(value)
      return Number.isNaN(date.getTime()) ? '' : TIME.format(date)
    }
    const quotaValue = item => item.remaining !== undefined
      ? `接口余量 ${item.remaining} / ${item.total} ${item.unit || ''}`
      : item.remainingPercent !== undefined ? `剩余 ${Math.round(item.remainingPercent)}%` : '未提供'
    /** True when a window carries at least one real figure worth a row. */
    function hasFigures(item) {
      return item.remainingPercent !== undefined || item.used !== undefined
        || item.remaining !== undefined || item.total !== undefined
    }
    /** Normalise a pool's extras, which may be a string or an array of {label, value}. */
    function detailExtras(details) {
      if (!details) return []
      if (Array.isArray(details)) return details.filter(row => row && row.label && row.value !== undefined && row.value !== null)
      return [{ label: '附加信息', value: String(details) }]
    }
    /**
     * Everything the detail view can show for a pool: the raw figures of each window plus the
     * provider-specific extras. The card only ever shows the derived remaining percentage, so this
     * is where the absolute numbers surface.
     */
    function detailRows(pool) {
      const rows = []
      const withUnit = (value, unit) => `${value}${unit ? ` ${unit}` : ''}`
      for (const item of pool.windows || []) {
        if (item.used !== undefined) rows.push({ label: `${item.label} · 已用`, value: withUnit(item.used, item.unit) })
        if (item.remaining !== undefined) rows.push({ label: `${item.label} · 剩余`, value: withUnit(item.remaining, item.unit) })
        if (item.total !== undefined) rows.push({ label: `${item.label} · 总额`, value: withUnit(item.total, item.unit) })
        if (item.usedPercent !== undefined) rows.push({ label: `${item.label} · 已用比例`, value: `${Math.round(item.usedPercent)}%` })
        if (item.remainingPercent !== undefined) rows.push({ label: `${item.label} · 剩余比例`, value: `${Math.round(item.remainingPercent)}%` })
        if (item.resetAt) rows.push({ label: `${item.label} · 重置`, value: formatTime(item.resetAt) })
        if (item.note) rows.push({ label: `${item.label} · 说明`, value: item.note })
      }
      return rows.concat(detailExtras(pool.details))
    }
    function DetailTable({ pool }) {
      const rows = detailRows(pool)
      return h('div', { style: S.detail },
        rows.map((row, index) => h('div', { style: S.detailRow, key: `${row.label}-${index}` },
          h('span', { style: S.detailKey }, row.label),
          h('span', { style: S.detailVal }, row.value))))
    }
    /**
     * The exact payload the host returned, pretty-printed. When a provider answers something
     * unexpected this is the only honest answer: the parsed view drops whatever it cannot place.
     */
    function RawBlock({ label, value }) {
      // The hook runs before the early return: a component that skips hooks on some renders is
      // exactly how the panel turned into a white screen once.
      const [open, setOpen] = useState(false)
      let body
      try { body = typeof value === 'string' ? value : JSON.stringify(value, null, 2) } catch { body = String(value) }
      if (value === undefined) return null
      return h('div', { style: S.rawBox },
        h('div', { style: S.secHead },
          h('span', { style: S.secTitle }, label),
          Button({ label: open ? '收起原文' : '展开原文', compact: true, onClick: () => setOpen(!open) },
            open ? '收起原文' : '展开原文')),
        open && h('pre', { style: S.rawPre }, body))
    }

    /** Metric chip used for the telemetry-style figures under each window. */
    function Chip({ label, value, title }) {
      return h('span', { style: S.chip, title: title ?? label },
        h('span', { style: { opacity: 0.75 } }, label),
        h('span', { style: { color: C.text, fontWeight: 600 } }, value))
    }
    function WindowRow({ item, showUsed = false }) {
      // `remaining` stays the source of truth for health: the colour must mean the same thing in both
      // modes, so a nearly-exhausted window reads orange whether it is shown as 5% left or 95% used.
      const remaining = typeof item.remainingPercent === 'number' ? Math.max(0, Math.min(100, item.remainingPercent)) : undefined
      const shown = shownPercent(item, showUsed)
      const reset = item.resetAt ? `${formatTime(item.resetAt)} 重置` : (item.note || '按供应商窗口恢复')
      const left = shown === undefined ? '未提供比例' : `${showUsed ? '已用' : '剩余'} ${Math.round(shown)}%`
      const usedText = item.used === undefined
        ? null
        : `${item.used}${item.total === undefined ? '' : ` / ${item.total}`}${item.unit ? ` ${item.unit}` : ''}`
      return h('div', { style: S.win },
        h('div', { style: S.rowTop },
          h('span', { style: { color: C.text, fontWeight: 500 } }, item.label),
          h('span', { style: { ...S.metaInline, fontWeight: 600, color: C.text } }, left)),
        // The bar always draws the figure it is labelled with, so the filled part matches the number
        // above it; the hatched track is simply what is left over.
        h('div', { style: S.bar, role: 'progressbar', 'aria-label': `${item.label}${showUsed ? '已用' : '剩余'}额度`, 'aria-valuenow': shown === undefined ? 0 : Math.round(shown), 'aria-valuemin': 0, 'aria-valuemax': 100 },
          shown !== undefined && h('div', { style: { height: '100%', width: `${shown}%`, background: fillFor(remaining), borderRadius: 99 } })),
        h('div', { style: { ...S.meta, justifyContent: 'flex-start', flexWrap: 'wrap', gap: 4 } },
          usedText && h(Chip, { label: '已用', value: usedText }),
          item.remaining !== undefined && h(Chip, { label: '接口余量', value: `${item.remaining}${item.unit ? ` ${item.unit}` : ''}` }),
          h('span', { style: S.metaInline }, reset)),
        shown === undefined && item.remaining === undefined && h('div', { style: { ...S.meta, color: C.warn } }, '该窗口未返回可解析的余量'),
      )
    }
    /**
     * One segment of the provider filter. The active segment is the solid ink control; the rest sit
     * on the subtle track. Each carries a square status dot, matching the reference page's markers.
     */
    /**
     * Inline progress marker for a button that is already working.
     * `tone: 'currentColor'` makes the ring follow the button's own label color, and the track is
     * omitted because a 12px two-tone ring reads as a smudge.
     */
    /**
     * Refresh glyph. While a refresh is in flight the glyph itself rotates, so the control keeps a
     * single shape instead of swapping text for a ring. `role="status"` is only set while spinning,
     * so a resting button carries no live region.
     */
    function RefreshIcon({ size = 13, spinning = false, label }) {
      const glyph = [
        h('path', { d: 'M20.5 12a8.5 8.5 0 1 1-2.62-6.14', key: 'arc' }),
        h('path', { d: 'M20.5 3.2v5.2h-5.2', key: 'head' }),
      ]
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
        ...(spinning ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true }),
        style: { display: 'block', flex: '0 0 auto' },
      },
        // Rotating the group keeps the spin centred on the glyph; see Spinner for why the root
        // <svg> must not carry the transform.
        h('g', null, ...(spinning
          ? glyph.concat([h('animateTransform', {
            key: 'spin', attributeName: 'transform', type: 'rotate',
            from: '0 12 12', to: '360 12 12', dur: '0.9s', repeatCount: 'indefinite',
          })])
          : glyph)))
    }
    /**
     * A select replacement: a button that opens the plugin's own option list.
     *
     * DSH ships no Select primitive — its own dropdowns are Menu popups — and a native <select> draws
     * its option list with the operating system's theme, which is why the form's fields still read as
     * "native" next to the rest of the panel. It also repaints itself while focused, which is what
     * made the outline vanish on click. A button plus our own list fixes both, and the list takes the
     * host's compactList metrics so it still looks like DSH.
     */
    /**
     * Popup state shared by the select control and the settings menu.
     *
     * The list is drawn with `position: fixed` from coordinates measured when it opens, for one
     * reason: the toolbar holding these controls clips its overflow (`overflow: hidden`, added so a
     * squeezed header cannot paint over its neighbours), and an absolutely positioned child is
     * clipped by that ancestor — the sort menu did open, it was simply invisible. Fixed positioning
     * is measured against the viewport, so no ancestor clip applies and no portal host is needed.
     *
     * @param align - which edge of the trigger the list is pinned to.
     * @returns the open flag, both refs, the measured style, and a toggle that measures first.
     */
    function usePopup(align = 'left') {
      const [open, setOpen] = useState(false)
      const [placement, setPlacement] = useState(undefined)
      const wrapRef = useRef(null)
      const listRef = useRef(null)
      // Place the list under the trigger, flipping above it when there is no room below. Without a
      // measurable trigger (a non-DOM test environment) the caller keeps its anchored fallback.
      const place = () => {
        const trigger = wrapRef.current
        if (!trigger || typeof trigger.getBoundingClientRect !== 'function') { setPlacement(undefined); return }
        const rect = trigger.getBoundingClientRect()
        const viewportHeight = typeof window === 'undefined' ? 0 : window.innerHeight
        const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth
        const width = Math.min(240, Math.max(rect.width, 120))
        const roomBelow = viewportHeight - rect.bottom
        const above = roomBelow < 180
        // Keep the popup inside the viewport horizontally; `align: right` pins it to the trigger's
        // trailing edge, which is what the toolbar's right-aligned control expects.
 const rawLeft = align === 'right' ? rect.right - width : rect.left
        const left = Math.max(4, Math.min(rawLeft, Math.max(4, viewportWidth - width - 4)))
        setPlacement({
          position: 'fixed', width, left,
          ...(above ? { bottom: viewportHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        })
      }
      useEffect(() => {
        if (!open) return
        const onDown = event => {
          const wrap = wrapRef.current
          const list = listRef.current
          // The list is positioned against the viewport rather than nested in the wrapper, so a click
          // inside it must not be mistaken for an outside click.
          if (wrap && typeof wrap.contains === 'function' && wrap.contains(event.target)) return
          if (list && typeof list.contains === 'function' && list.contains(event.target)) return
          setOpen(false)
        }
        const onKey = event => { if (event.key === 'Escape') setOpen(false) }
        // A fixed popup does not follow its anchor, so scrolling or resizing closes it instead of
        // leaving it stranded over the wrong card.
        const onMove = () => setOpen(false)
        const doc = typeof document === 'undefined' ? undefined : document
        if (!doc || typeof doc.addEventListener !== 'function') return
        doc.addEventListener('mousedown', onDown)
        doc.addEventListener('keydown', onKey)
        window.addEventListener('scroll', onMove, true)
        window.addEventListener('resize', onMove)
        return () => {
          doc.removeEventListener('mousedown', onDown)
          doc.removeEventListener('keydown', onKey)
          window.removeEventListener('scroll', onMove, true)
          window.removeEventListener('resize', onMove)
        }
      }, [open])
      return {
        open, setOpen, place, wrapRef, listRef,
        listStyle: placement ? { ...S.dropList, ...placement, maxWidth: 'none' } : undefined,
        toggle() { if (!open) place(); setOpen(!open) },
      }
    }
    /**
     * One toolbar button that owns both card-wide preferences: sort order and which of the two
     * readings a card leads with.
     *
     * They were two separate controls — an icon button and a segmented strip under the header — which
     * spent a whole row on the display switch and left two places to look for `设置`. A single button
     * with a two-section menu keeps the header to one row of icons and says plainly that these are
     * both settings.
     */
    function SettingsMenu({ showUsed, sort, showSort, disabled = false, onShowUsed, onSort }) {
      const { open, setOpen, wrapRef, listRef, toggle, listStyle } = usePopup('right')
      const sortLabel = (SORT_LABELS[sort] ?? SORT_LABELS.default)
      // The trigger is an icon, so the tooltip is the only place that can state the current values.
      const summary = `设置：${showUsed ? '显示用量' : '显示剩余量'}${showSort ? ` · ${sortLabel}` : ''}`
      const close = () => setOpen(false)
      const row = (label, active, onClick, key) => h('button', {
        key, type: 'button', role: 'menuitemradio', 'aria-checked': active, 'aria-label': label,
        style: S.dropdownItem, onClick,
        // Pointer and keyboard both take the host's interactive fill; the browser ring would double it.
        onMouseEnter: event => { event.currentTarget.style.background = C.subtle },
        onMouseLeave: event => { event.currentTarget.style.background = 'transparent' },
        onFocus: event => { event.currentTarget.style.background = C.subtle },
        onBlur: event => { event.currentTarget.style.background = 'transparent' },
      },
        h('span', { style: { ...S.dropdownText, flex: '1 1 auto' } }, label),
        active && h('span', { style: S.menuTick, 'aria-hidden': 'true' }, h(Icon, { name: 'check', size: 11 })))
      const list = listStyle || { ...S.dropdownList, left: 'auto', right: 0 }
      return h('div', { ref: wrapRef, style: { ...S.dropdownWrap, flex: '0 0 auto', maxWidth: 'none' }, title: summary },
        h('button', {
          type: 'button',
          style: { ...S.dropdownTrigger, width: 26, minWidth: 26, minHeight: 26, padding: 0, justifyContent: 'center', fontSize: 12 },
          'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-label': '显示与排序设置', title: summary, disabled,
          onClick: () => { if (!disabled) toggle() },
          ...hoverFor(S.dropdownTrigger.background, disabled),
          onFocus: event => { if (!disabled) event.currentTarget.style.borderColor = 'var(--dsw-alias-state-business-primary, #2f6feb)' },
          onBlur: event => { event.currentTarget.style.borderColor = C.border2 },
        }, h('span', { style: { ...S.caret, color: 'inherit' }, 'aria-hidden': 'true' }, h(Icon, { name: 'settings', size: 16 }))),
        open && h('div', { ref: listRef, role: 'menu', 'aria-label': '显示与排序设置', style: list },
          showSort && h('div', { style: S.menuSection, key: 'sec-sort' }, '排序方式'),
          showSort && Object.keys(SORT_LABELS).map(value => row(SORT_LABELS[value], sort === value, () => {
            onSort(value)
            close()
          }, `sort-${value}`)),
          h('div', { style: S.menuSection, key: 'sec-view' }, '卡片显示'),
          ...['remaining', 'used'].map(mode => row(mode === 'used' ? '显示用量' : '显示剩余量',
            (mode === 'used') === showUsed,
            () => {
              onShowUsed(mode === 'used')
              close()
            },
            `view-${mode}`))))
    }
    function Dropdown({ label, value, options, onChange, disabled = false, title, placeholder, compact = false, align = 'left', iconOnly = false, icon = 'down' }) {
      const { open, setOpen, listStyle, wrapRef, listRef, toggle } = usePopup(align)
      const current = options.find(option => option.value === value)
      const text = current ? current.label : (placeholder ?? '请选择')
      const trigger = disabled ? S.dropdownTriggerLocked : S.dropdownTrigger
      const wrap = iconOnly
        ? { ...S.dropdownWrap, flex: '0 0 auto', maxWidth: 'none' }
        : compact ? { ...S.dropdownWrap, flex: '0 0 auto', maxWidth: 120 } : S.dropdownWrap
      // Measured coordinates win; the anchored variant stays as the no-DOM fallback.
      const list = listStyle
        || (align === 'right' ? { ...S.dropdownList, left: 'auto', right: 0 } : S.dropdownList)
      const choose = option => { onChange({ target: { value: option.value } }); setOpen(false) }
      // An icon-only trigger has no visible label, so its tooltip carries the current choice and the
      // chosen row is ticked — otherwise nothing on screen would say which order is active.
      const triggerTitle = iconOnly ? `${title ?? label}：${text}` : (title ?? label)
      return h('div', { ref: wrapRef, style: wrap, title: triggerTitle },
        h('button', {
          type: 'button',
          style: iconOnly
            ? { ...trigger, width: 26, minWidth: 26, minHeight: 26, padding: 0, justifyContent: 'center', fontSize: 12 }
            : compact ? { ...trigger, width: 'auto', minHeight: 26, padding: '0 4px 0 8px', fontSize: 11, lineHeight: '18px' } : trigger,
          'aria-haspopup': 'listbox', 'aria-expanded': open, 'aria-label': label, title: triggerTitle, disabled,
          onClick: () => { if (!disabled) toggle() },
          ...hoverFor(trigger.background, disabled),
          // The host's Input tints its border to the business colour on focus; do the same by hand.
          onFocus: event => { if (!disabled) event.currentTarget.style.borderColor = 'var(--dsw-alias-state-business-primary, #2f6feb)' },
          onBlur: event => { event.currentTarget.style.borderColor = C.border2 },
        },
          iconOnly
            ? h('span', { style: { ...S.caret, color: 'inherit' }, 'aria-hidden': 'true' }, h(Icon, { name: icon, size: 14 }))
            : h('span', { style: compact ? { ...S.dropdownText, maxWidth: 92 } : S.dropdownText }, text),
          !iconOnly && h('span', { style: S.caret, 'aria-hidden': 'true' }, h(Icon, { name: 'down', size: 12 }))),
        open && h('div', { ref: listRef, role: 'listbox', 'aria-label': label, style: list },
          options.map(option => h('button', {
            key: option.value, type: 'button', role: 'option', 'aria-selected': option.value === value,
            style: S.dropdownItem, onClick: () => choose(option),
            // Pointer and keyboard both take the host's interactive fill; the browser ring would double it.
            onMouseEnter: event => { event.currentTarget.style.background = C.subtle },
            onMouseLeave: event => { event.currentTarget.style.background = 'transparent' },
            onFocus: event => { event.currentTarget.style.background = C.subtle },
            onBlur: event => { event.currentTarget.style.background = 'transparent' },
          },
            // The chosen row is ticked, since the trigger no longer spells it out.
            h('span', { style: { ...S.dropdownText, flex: '1 1 auto' } }, option.label),
            option.value === value && h('span', { style: { color: C.ok, flex: '0 0 auto' }, 'aria-hidden': 'true' }, h(Icon, { name: 'check', size: 11 }))))))
    }
    function Pill({ label, active, onClick }) {
      // An inactive pill sat on a transparent track, so nothing moved under the pointer. It now
      // takes the subtle fill and a soft shadow on hover, matching the rest of the panel.
      const base = active ? { ...S.pill, ...S.pillOn } : S.pill
      return h('button', {
        type: 'button', onClick, title: label, 'aria-label': label, 'aria-pressed': active,
        style: base,
        onMouseEnter: event => {
          if (active) return
          // A faint lift, so unselected segments stay flat compared with the raised selection.
          event.currentTarget.style.background = C.borderSoft
          event.currentTarget.style.color = C.text
        },
        onMouseLeave: event => {
          if (active) return
          event.currentTarget.style.background = 'transparent'
          event.currentTarget.style.color = C.sub
        },
      },
        // No status dot here. Each card's header already carries the same tone, so the dot only said
        // it twice: it read green whenever any account of the provider had been fetched, and on the
        // selected segment it was painted with the inverted text colour — invisible on the light pill.
        h('span', null, label))
    }
    function AccountCard({ account, snapshot, busy, onRefresh, onEdit, folded, onFold, showUsed = false }) {
      const [expanded, setExpanded] = useState(false)
      const running = busy && snapshot?.status !== 'ok' && snapshot?.status !== 'error'
      // A window with no figure at all carries no information, and a pool made only of those would
      // render as a mostly blank block. Drop them so the card only spends space on real numbers.
      const pools = (snapshot?.pools || [])
        .map(pool => ({ ...pool, windows: (pool.windows || []).filter(hasFigures) }))
        .filter(pool => pool.windows.length > 0)
      const hasDetails = pools.some(pool => detailRows(pool).length > 0)
      const tone = snapshot?.error ? C.danger : snapshot?.status === 'ok' ? C.live : running ? C.warn : C.idle
      // No subtitle line. Everything it used to say is already on the card: the title is the account
      // name, the badge beside it is the plan, the status dot carries the tone, a running query spins
      // the refresh button, and a failure prints its own message in the body. Restating the provider
      // and region only spent a line of a narrow dock on text the reader can already see.
      // Folded cards keep one line of signal: the tightest window across every pool.
      const tightest = pools
        .flatMap(pool => pool.windows.map(window => ({ window, pool })))
        .filter(row => typeof row.window.remainingPercent === 'number')
        .sort((a, b) => a.window.remainingPercent - b.window.remainingPercent)[0]
      return h('article', { style: S.card },
        h('div', { style: S.cardHead },
          h('div', { style: S.headL },
            h('div', { style: S.nameRow },
              h('span', { style: { ...S.dot, background: tone } }),
              h('span', { style: S.name }, account.title),
              h('span', { style: S.badge }, snapshot?.plan || providerNames[account.provider]))),
          h('div', { style: S.headTools },
            // The fetch time and refresh live in this row. They used to own a line under a `用量`
            // heading, which spent a whole card row on a word the figures below already imply.
            // The timestamp shrinks first (see S.headTime), so the buttons always stay on the row.
            !folded && h('span', { style: S.headTime, title: '最近一次获取用量的时间' },
              snapshot?.fetchedAt ? formatTime(snapshot.fetchedAt) : '尚未获取'),
            // `enabled` only governs automatic polling; a manual refresh has to stay available, or
            // the account can never be inspected without switching the timer back on first.
            !folded && Button({ label: `刷新${account.title}`, compact: true, iconOnly: true, disabled: busy, onClick: () => onRefresh(account.id) },
              h(RefreshIcon, { spinning: busy, label: `${account.title} 正在刷新` })),
            Button({ label: `编辑${account.title}`, compact: true, iconOnly: true, onClick: () => onEdit(account) }, h(Icon, { name: 'edit' })),
            // Fold sits last so the chevron is always in the same place down the card column.
            Button({
              label: folded ? `展开${account.title}` : `折叠${account.title}`,
              compact: true, iconOnly: true, onClick: () => onFold(account.id),
            }, h(Icon, { name: folded ? 'right' : 'down' })))),
        folded && h('div', { style: S.foldSummary },
          tightest
            ? [
              // The folded line follows the same switch as the rows below it, otherwise collapsing a
              // card would silently change which of the two readings the user is looking at.
              h('span', { style: S.metaInline }, `${tightest.pool.label} · ${tightest.window.label} ${showUsed ? '已用' : '剩余'}`),
              h('span', { style: { ...S.foldValue, color: fillFor(tightest.window.remainingPercent) } }, `${Math.round(shownPercent(tightest.window, showUsed))}%`),
            ]
            : h('span', { style: S.metaInline }, snapshot?.error ? '查询失败' : '暂无余量数据'),
          snapshot?.error && h('span', { style: { ...S.metaInline, color: C.danger } }, snapshot.error.message)),
        !folded && snapshot?.stale && h('div', { style: S.stale }, `上次成功 ${formatTime(snapshot.lastSuccessAt)}，以下为过期数据`),
        !folded && pools.map(pool => h('section', { style: S.pool, key: pool.id },
          pools.length > 1 && h('div', { style: S.poolLabel }, pool.label),
          pool.windows.map((item, index) => h(WindowRow, { item, showUsed, key: item.id || `w${index}` })),
          expanded && h(DetailTable, { pool }))),
        !folded && !pools.length && !snapshot?.error && h('div', { style: S.meta },
          snapshot?.status === 'ok' ? '这次查询没有返回可显示的余量数据' : '尚未获取余量'),
        snapshot?.error && h('div', { style: S.error, role: 'alert' },
          h('div', null, snapshot.error.message),
          h('div', { style: { ...S.help, marginTop: 2 } }, adviceFor(snapshot.error, snapshot.error.message))),
        // The footer only earns its separator when there is a detail table to reveal.
        !folded && hasDetails && h('div', { style: S.foot },
          hasDetails && h('div', { style: S.inline },
            Button({ label: expanded ? '收起明细' : '查看明细', compact: true, onClick: () => setExpanded(!expanded) }, expanded ? '收起' : '明细'))),
      )
    }
    /**
     * Secret entry with an explicit reveal toggle, so a pasted key can be checked before saving.
     * Only the value typed in this form is revealed; a stored credential never reaches the browser.
     */
    function SecretInput({ value, onChange, placeholder, required, reveal, onToggle }) {
      return h('div', { style: S.secretRow },
        h('input', {
          style: { ...S.input, ...S.secretInput },
          type: reveal ? 'text' : 'password',
          // Chrome ignores autocomplete="off" on password inputs and fills saved credentials anyway;
          // "new-password" is the value it honours when the field must never be prefilled.
          autoComplete: 'new-password',
          spellCheck: false,
          'data-starts-empty': 'true',
          value,
          onChange,
          placeholder,
          required,
        }),
        Button({
          label: reveal ? '隐藏 Key 明文' : '显示 Key 明文',
          compact: true,
          onClick: onToggle,
        }, reveal ? '隐藏' : '显示'),
      )
    }
    function AccountForm({ initial, snapshot, onCancel, onSave, onRemove, onProbe, onTest, busy, error }) {
      const formRef = useRef(null)
      const [provider, setProvider] = useState(initial?.provider || 'glm')
      const [title, setTitle] = useState(initial?.title || '')
      const [region, setRegion] = useState(initial?.options?.region || 'cn')
      // A stored plan that is no longer offered (the old `auto`) starts unselected, so the user has
      // to make an explicit choice instead of inheriting a silent guess.
      const [product, setProduct] = useState(volcanoProducts[initial?.options?.product] ? initial.options.product : '')
      const [volcanoAuth, setVolcanoAuth] = useState(initial?.options?.auth || 'aksk')
      const [accessKeyId, setAccessKeyId] = useState('')
      const [secretAccessKey, setSecretAccessKey] = useState('')
      const [secret, setSecret] = useState('')
      const [reveal, setReveal] = useState(false)
      const [enabled, setEnabled] = useState(initial?.enabled !== false)
      const [probe, setProbe] = useState(undefined)
      const [refreshMinutes, setRefreshMinutes] = useState(initial?.refreshMinutes ?? 5)
      const [debugging, setDebugging] = useState(false)
      const [testing, setTesting] = useState(false)
      const [testResult, setTestResult] = useState(undefined)
      // A browser or a password manager can repopulate a freshly mounted form with the credentials
      // of the previous submission, which looks exactly like the old account's data leaking into a
      // new one. Every controlled field starts at "" here, so a value present in the DOM right after
      // mount can only have been injected: clear those fields once so the screen matches the state.
      useEffect(() => {
        const node = formRef.current
        if (!node || typeof node.querySelectorAll !== 'function') return
        for (const field of node.querySelectorAll('input[data-starts-empty="true"]')) {
          if (!field.value) continue
          field.value = ''
          if (typeof Event === 'function') field.dispatchEvent(new Event('input', { bubbles: true }))
        }
      }, [])
      const volcanoKeys = provider === 'volcano' && volcanoAuth === 'aksk'
      const localAuth = provider === 'kimi' || (provider === 'volcano' && volcanoAuth === 'cli')
      // Both halves are needed together; one without the other can only fail later.
      const keyPairIncomplete = volcanoKeys && Boolean(accessKeyId.trim()) !== Boolean(secretAccessKey.trim())
      // A stored credential can be tested without retyping it, so `initial` unlocks the button.
      const missingSecret = (provider === 'glm' || provider === 'minimax' || provider === 'opencode') && !secret.trim() && !initial
      const productMissing = provider === 'volcano' && !product
      const canTest = !testing && !keyPairIncomplete && !missingSecret && !productMissing
      const currentSecret = volcanoKeys
        ? [accessKeyId.trim(), secretAccessKey.trim()].filter(Boolean).join('\n')
        : secret.trim()
      const runTest = async () => {
        setTesting(true); setTestResult(undefined)
        try {
          const result = await onTest(jsonSafe({
            // `title` is required by the request schema; the field may still be empty at this point.
            account: { id: initial?.id, provider, title: title.trim() || providerNames[provider],
              options: provider === 'volcano' ? { product, auth: volcanoAuth } : provider === 'opencode' ? {} : { region } },
            secret: currentSecret || undefined,
          }))
          setTestResult(result?.ok
            ? { ok: true, plan: result.plan, pools: result.pools, raw: result }
            : { ok: false, error: result?.error, message: result?.message, raw: result })
        } catch (failure) {
          setTestResult({
            ok: false,
            error: failure?.code ? { code: failure.code } : undefined,
            message: String(failure?.message || failure),
            raw: failure?.raw,
          })
        } finally { setTesting(false) }
      }
      const needsKey = provider === 'glm' || provider === 'minimax' || provider === 'opencode'
      return h('form', {
        style: S.card,
        ref: formRef,
        autoComplete: 'off',
        onSubmit: event => {
          event.preventDefault()
          const volcanoSecret = volcanoKeys ? [accessKeyId.trim(), secretAccessKey.trim()].filter(Boolean).join('\n') : secret
          // The interval input holds whatever was typed until it blurs, and a submit from the Enter
          // key never blurs it. The wire schema wants an integer in 1..1440, so normalise here rather
          // than trusting the blur handler: a typed "10" or an emptied field used to be refused by the
          // gateway as "failed boundary validation".
          const typed = Math.round(Number(refreshMinutes))
          const minutes = Number.isFinite(typed) && typed >= 1 ? Math.min(1440, typed) : 5
          // Returning the promise keeps the handler awaitable; React ignores the value.
          // `jsonSafe` removes the keys whose value is undefined (`credentialRef` for plugin-owned
          // accounts, `id` for a new one) instead of sending them as undefined properties.
          return onSave(jsonSafe({
            account: { id: initial?.id, provider, title, enabled,
              credentialRef: initial?.credentialSource === 'dsh' ? initial.credentialRef : undefined,
              options: provider === 'volcano' ? { product, auth: volcanoAuth } : provider === 'opencode' ? {} : { region }, refreshMinutes: minutes },
            secret: volcanoSecret,
          }))
        },
      },
        h('h2', { style: S.title }, initial ? '编辑订阅' : '添加订阅'),
        h('label', { style: S.field }, '供应商',
          h(Dropdown, {
            key: 'provider',
            label: '供应商', value: provider, disabled: !!initial,
            title: initial ? '已保存的订阅不能更换供应商；如需更换请新建一个' : '供应商',
            onChange: event => { setProvider(event.target.value); setProbe(undefined) },
            options: Object.entries(providerNames).map(([value, label]) => ({ value, label })),
          })),
        h('p', { style: S.help }, providerHints[provider]),
        h('label', { style: S.field }, '名称',
          h('input', {
            style: S.input, value: title, onChange: event => setTitle(event.target.value),
            placeholder: `例如：${providerNames[provider]}主账号`, required: true, maxLength: 80,
            autoComplete: 'off', spellCheck: false,
            // Only a create form starts empty; an edit form legitimately shows the saved name.
            ...(initial ? {} : { 'data-starts-empty': 'true' }),
          }),
          h('p', { style: S.help }, initial ? '改名只影响面板显示。' : '新建时这里是空的，需要自己填；只影响面板显示，不改动 DSH 模型配置。')),
        provider !== 'volcano' && provider !== 'opencode' && h('label', { style: S.field }, '区域',
          h(Dropdown, { key: 'region', label: '区域', value: region, onChange: event => setRegion(event.target.value),
            options: [{ value: 'cn', label: '国内' }, { value: 'global', label: '国际' }] })),
        provider === 'volcano' && h('label', { style: S.field }, '认证方式',
          h(Dropdown, { key: 'auth', label: '认证方式', value: volcanoAuth, onChange: event => { setVolcanoAuth(event.target.value); setProbe(undefined) },
            options: [{ value: 'aksk', label: 'Access Key（推荐）' }, { value: 'cli', label: '复用本机 arkcli 登录态' }] }),
          h('p', { style: S.help }, volcanoAuth === 'aksk'
            ? '额度接口在控制面，只认 Access Key 签名，不认方舟推理 API Key。'
            : '复用本机已登录的官方 arkcli，需要在终端执行过 arkcli auth login volc-sso。')),
        provider === 'volcano' && h('label', { style: S.field }, '套餐类型',
          h(Dropdown, { key: 'product', label: '套餐类型', value: product, onChange: event => setProduct(event.target.value),
            placeholder: '请选择套餐类型',
            options: Object.entries(volcanoProducts).map(([value, label]) => ({ value, label })) }),
          h('p', { style: { ...S.help, ...(product ? {} : { color: C.warn }) } },
            product ? '插件按这个套餐查询，不再自动探测。' : '请手动选择你的火山方舟套餐类型。')),
        provider === 'volcano' && volcanoAuth === 'aksk' && h('p', { style: S.help },
          '还没有 Access Key？',
          h('a', {
            href: 'https://console.volcengine.com/iam/keymanage',
            target: '_blank', rel: 'noreferrer noopener',
            style: S.link,
          }, '到火山引擎控制台创建或查看'),
          '（访问控制 → 访问密钥）。'),
        volcanoKeys && h('label', { style: S.field }, initial ? '替换 Access Key ID（可选）' : 'Access Key ID',
          h(SecretInput, {
            value: accessKeyId,
            onChange: event => setAccessKeyId(event.target.value),
            placeholder: initial ? '留空保留已有 Access Key' : '形如 AKLT…',
            required: !initial,
            reveal,
            onToggle: () => setReveal(!reveal),
          })),
        volcanoKeys && h('label', { style: S.field }, initial ? '替换 Secret Access Key（可选）' : 'Secret Access Key',
          h(SecretInput, {
            value: secretAccessKey,
            onChange: event => setSecretAccessKey(event.target.value),
            placeholder: initial ? '留空保留已有 Secret' : '控制台「API 访问密钥」里的 Secret',
            required: !initial,
            reveal,
            onToggle: () => setReveal(!reveal),
          }),
          h('p', { style: S.help }, initial
            ? '已保存的密钥不会回传浏览器；两项都留空表示不改。'
            : '建议用只有 ArkReadOnlyAccess 读权限的子账号密钥。'),
          keyPairIncomplete && h('p', { style: S.error }, 'Access Key ID 和 Secret Access Key 需要同时填写。')),
        localAuth && h('div', { style: S.field }, '本机登录态',
          h('div', { style: S.inline },
            Button({ label: '检测本机登录态', onClick: async () => {
              setProbe({ pending: true })
              try { setProbe(await onProbe(provider)) } catch (failure) { setProbe({ configured: false, error: String(failure?.message || failure) }) }
            } }, probe?.pending ? '检测中…' : '检测本机登录态'),
            probe && !probe.pending && (probe.configured
              ? h('span', { style: S.ok }, probe.hint || '已检测到')
              : h('span', { style: S.error }, probe.hint || probe.error || '未检测到')))),
        provider === 'kimi' && h('label', { style: S.field }, initial?.credentialSource === 'dsh' ? '替换为独立凭据（可选）' : '访问令牌（可选）',
          h(SecretInput, {
            value: secret,
            onChange: event => setSecret(event.target.value),
            placeholder: initial ? '留空保留已有凭据' : '留空则使用本机 Kimi Code 登录态',
            reveal,
            onToggle: () => setReveal(!reveal),
          }),
          initial && h('p', { style: S.help }, '已保存的凭据不会回传浏览器；此处显示的是本次新输入的内容。')),
        needsKey && h('label', { style: S.field }, initial?.credentialSource === 'dsh' ? '替换为独立凭据（可选）' : 'API Key',
          h(SecretInput, {
            value: secret,
            onChange: event => setSecret(event.target.value),
            placeholder: initial ? '留空已有凭据' : '粘贴 API Key',
            required: !initial,
            reveal,
            onToggle: () => setReveal(!reveal),
          }),
          initial && h('p', { style: S.help }, '已保存的凭据不会回传浏览器；此处显示的是本次新输入的内容。')),
        h('label', { style: { ...S.field, flexDirection: 'row', alignItems: 'center', gap: 6 } },
          h('input', { type: 'checkbox', checked: enabled, onChange: event => setEnabled(event.target.checked) }), '启用自动查询',
          h('span', { style: { ...S.help, margin: 0 } }, '（默认开启）')),
        h('label', { style: S.field }, '自动刷新间隔（分钟，1–1440）',
          h('input', {
            style: S.input, type: 'number', min: 1, max: 1440, step: 1,
            value: refreshMinutes,
            onChange: event => setRefreshMinutes(event.target.value),
            onBlur: () => setRefreshMinutes(value => Math.min(1440, Math.max(1, Math.round(Number(value) || 5)))),
          }),
          h('p', { style: S.help }, '默认 5 分钟，可改；每个账号独立生效，1 分钟为最小间隔。')),
        error && h('div', { style: S.error, role: 'alert' }, error),
        testResult && h('div', { style: S.advanced },
          h('div', { style: S.secHead },
            h('span', { style: { ...S.secTitle, color: testResult.ok ? C.ok : C.danger } },
              testResult.ok ? '测试成功' : '测试失败'),
            Button({ label: '关闭测试结果', compact: true, onClick: () => setTestResult(undefined) }, '关闭')),
          // Components go through `h`, never called directly: calling one inlines its hooks into
          // this component's hook list, and any change in the list unmounts the whole tree.
          ...(testResult.ok
            ? [
              // A preview of what the card will show, drawn with the same window row as the panel.
              h('div', { style: S.help, key: 'preview-hint' }, '预览：保存后卡片将显示成这样'),
              h('div', { style: S.previewBox, key: 'preview' },
                h('div', { style: S.detailRow },
                  h('span', { style: S.detailKey }, '套餐'),
                  h('span', { style: S.detailVal }, testResult.plan || '未知')),
                (testResult.pools || []).length === 0
                  ? h('div', { style: { ...S.help, color: C.warn } }, '返回里没有可解析的窗口')
                  : (testResult.pools || []).flatMap(pool => pool.windows.map(window => h('div', {
                    style: S.previewWin, key: `${pool.id}-${window.id}`,
                  },
                    h('div', { style: { ...S.help, fontWeight: 600 } }, `${pool.label} · ${window.label}`),
                    h(WindowRow, { key: 'row', item: window }))))),
            ]
            : [
              h('div', { style: S.error, key: 'failure' },
                (testResult.error && testResult.error.message) || testResult.message || '未知错误',
                h('div', { style: { ...S.help, marginTop: 2 } }, adviceFor(testResult.error, testResult.message))),
            ]),
          h(RawBlock, { key: 'raw', label: 'Remote 原文', value: testResult.raw })),
        initial && h('div', { style: S.advanced },
          h('div', { style: S.secHead },
            h('span', { style: S.secTitle }, '高级'),
            Button({ label: '查看调试信息', compact: true, onClick: () => setDebugging(!debugging) },
              h(Icon, { name: 'tune' }), debugging ? '收起调试' : '调试')),
          debugging && h(DebugPanel, { account: initial, snapshot, onClose: () => setDebugging(false) })),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingTop: 4 } },
          Button({ label: '测试获取额度', disabled: !canTest, onClick: runTest },
            testing ? h('span', { style: S.btnBusy }, h(Spinner, { size: 11, label: '正在测试获取额度', tone: 'currentColor', track: null }), '测试中') : '测试获取'),
          h('div', { style: S.inline },
            initial && Button({ label: '删除订阅', disabled: busy, onClick: () => { if (window.confirm(`删除“${initial.title}”？只删除额度配置，不影响 DSH 模型账号。`)) onRemove(initial.id) } }, '删除'),
            Button({ label: '取消', disabled: busy, onClick: onCancel }, '取消'),
            Button({ label: '保存订阅', primary: true, type: 'submit', disabled: busy || keyPairIncomplete || productMissing }, busy ? '保存中…' : '保存'))),
      )
    }
    /**
     * The account's raw state, for when a provider answers something the cards cannot explain.
     * It carries the config row and the last snapshot — references and numbers, never a secret —
     * with long strings clipped so one verbose provider cannot flood the panel.
     */
    function DebugPanel({ account, snapshot, onClose }) {
      const [copied, setCopied] = useState(false)
      const clip = value => {
        if (typeof value === 'string') return value.length > 400 ? `${value.slice(0, 400)}…（已截断 ${value.length - 400} 字）` : value
        if (Array.isArray(value)) return value.map(clip)
        if (value && typeof value === 'object') {
          return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item)]))
        }
        return value
      }
      let body
      try {
        body = JSON.stringify(clip({ account: account ?? null, snapshot: snapshot ?? null }), null, 2)
      } catch (failure) {
        body = `无法序列化：${String(failure?.message || failure)}`
      }
      const copy = () => {
        try {
          // Fire and forget: the browser may refuse without a user gesture, and the label is only a hint.
          void navigator.clipboard.writeText(body).then(() => setCopied(true), () => setCopied(false))
        } catch { setCopied(false) }
      }
      return h('div', { style: S.debugBox },
        h('div', { style: S.secHead },
          h('span', { style: S.secTitle }, '调试信息'),
          h('div', { style: S.inline },
            Button({ label: '复制调试信息', compact: true, onClick: copy }, copied ? '已复制' : '复制'),
            Button({ label: '关闭调试信息', compact: true, onClick: onClose }, '关闭'))),
        h('div', { style: S.help }, '只有配置引用与额度快照，不含密钥原文。'),
        h('pre', { style: S.rawPre }, body))
    }

    function App({ api }) {
      const [data, setData] = useState(null)
      const [view, setView] = useState('accounts')
      const [editing, setEditing] = useState(undefined)
      // Bumped on every open so the form is keyed per opening, not just per account. `useState`
      // initialisers only run on mount, so a reused component would keep the previous values.
      const [formSeq, setFormSeq] = useState(0)
      const [busy, setBusy] = useState({})
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const [tab, setTab] = useState('all')
      const [refreshMinutes, setRefreshMinutes] = useState(5)
      const [sort, setSort] = useState('default')
      // Per-account fold flags, so a dense list can be reduced to one line per subscription.
      const [folded, setFolded] = useState({})
      // The filter strip's scroll state. Declared after every pre-existing hook on purpose: the test
      // harness seeds App's first hook slots by position.
      const tabsRef = useRef(null)
      const [tabScroll, setTabScroll] = useState({ left: false, right: false })
      const timeout = (promise, label) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label}超时，请点重试`)), 12000)
        promise.then(value => { clearTimeout(timer); resolve(value) }, failure => { clearTimeout(timer); reject(failure) })
      })
      const settle = ms => new Promise(resolve => setTimeout(resolve, ms))
      // A config write reloads this plugin, so the Remote namespace can be briefly absent. Retry
      // instead of reporting a transient gap as "cannot read".
      const load = async (quiet = false) => {
        if (!quiet) setLoading(true)
        let failure
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            const result = await timeout(api.list(), '读取配置')
            setData(previous => {
              // Writing the config row reloads the plugin, and its snapshot cache lives in memory,
              // so a fresh list comes back with every account `idle`. Keep what the panel already
              // shows for accounts that still exist, otherwise a save blanks every other card.
              const known = new Map((previous?.snapshots || []).map(row => [row.accountId, row]))
              const snapshots = (result.snapshots || []).map(row => {
                const held = known.get(row.accountId)
                return row.status === 'idle' && held && held.status !== 'idle' ? held : row
              })
              return { ...result, snapshots }
            })
            setRefreshMinutes(result.refreshMinutes || 5); setError('')
            if (!quiet) setLoading(false)
            return true
          } catch (error) {
            failure = error
            await settle(300 + attempt * 350)
          }
        }
        if (!quiet) { setError(`读取配置失败：${failure?.message || failure}`); setLoading(false) }
        return false
      }
      const refresh = async accountId => {
        setBusy(value => ({ ...value, [accountId || 'all']: true }))
        try {
          // `jsonSafe` matters here too: called with no id this builds `{ accountId: undefined }`, and
          // the gateway's boundary check rejects `undefined` outright — it is not the codec that fails.
          // Every other call site already goes through it; this one was missed because the field is
          // optional in the schema, which is exactly the shape that slips past a schema review.
          const result = await timeout(api.refresh(jsonSafe({ accountId })), '刷新额度')
          setData(value => value ? { ...value, snapshots: [...value.snapshots.filter(item => !result.snapshots.some(row => row.accountId === item.accountId)), ...result.snapshots] } : value)
        } catch (failure) { setError(`刷新失败：${failure?.message || failure}`) } finally { setBusy(value => ({ ...value, [accountId || 'all']: false })) }
      }
      useEffect(() => { void load() }, [])
      useEffect(() => {
        if (loading || data === null) return
        const pending = data.accounts.filter(account => account.enabled && !data.snapshots.some(snapshot => snapshot.accountId === account.id && snapshot.status !== 'idle'))
        if (pending.length > 0) void refresh()
      }, [loading, data === null])
      useEffect(() => {
        // One timer per enabled account, each on its own interval (default: the plugin-level value).
        const timers = (data?.accounts ?? [])
          .filter(account => account.enabled)
          .map(account => setInterval(
            () => { void refresh(account.id) },
            Math.max(1, Number(account.refreshMinutes) || refreshMinutes) * 60000,
          ))
        return () => { for (const timer of timers) clearInterval(timer) }
      }, [refreshMinutes, (data?.accounts ?? []).map(account => `${account.id}:${account.refreshMinutes ?? ''}:${account.enabled}`).join('|')])
      // Overflow is measured on the scroller, whose width no longer depends on the arrows: the arrows
      // are overlaid, so showing one cannot change what it was measuring. A 2px slack absorbs the
      // sub-pixel rounding that otherwise makes an arrow appear and vanish on every resize.
      const syncTabs = () => {
        const element = tabsRef.current
        if (!element || typeof element.scrollWidth !== 'number' || typeof element.clientWidth !== 'number') return
        const room = element.scrollWidth - element.clientWidth
        if (room <= 2) { setTabScroll(current => (current.left || current.right ? { left: false, right: false } : current)); return }
        const next = { left: element.scrollLeft > 2, right: room - element.scrollLeft > 2 }
        setTabScroll(current => (current.left === next.left && current.right === next.right ? current : next))
      }
      // One step reveals roughly a segment's worth. A fixed 160px step jumped past several segments
      // when the dock was collapsed narrow, which is what made the strip feel out of control.
      const scrollTabs = delta => {
        const element = tabsRef.current
        if (!element || typeof element.scrollBy !== 'function') return
        const step = (delta > 0 ? 1 : -1) * Math.max(72, Math.min(260, Math.round(element.clientWidth * 0.7)))
        const calm = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        element.scrollBy({ left: step, behavior: calm ? 'auto' : 'smooth' })
      }
      const tabSignature = `${view}:${(data?.accounts ?? []).map(account => account.provider).join(',')}`
      useEffect(() => {
        const element = tabsRef.current
        if (!element) return
        syncTabs()
        // Measure once more after layout settles: the first pass can run before the dock has given the
        // strip its final width, which left the arrows hidden on a strip that did overflow.
        const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => syncTabs()) : undefined
        if (typeof window === 'undefined' || typeof window.ResizeObserver !== 'function') return
        // The dock can be resized, so re-measure when its width changes.
        const observer = new window.ResizeObserver(() => syncTabs())
        observer.observe(element)
        return () => {
          observer.disconnect()
          if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
        }
      }, [tabSignature])
      const probe = async provider => {
        try {
          const result = await timeout(api.probe(), '检测登录态')
          return result?.[provider] || { configured: false, hint: '未检测到登录态' }
        } catch (failure) { return { configured: false, error: String(failure?.message || failure) } }
      }
      // The display switch writes the plugin-wide config row. That write reloads the plugin, so read
      // the config back afterwards rather than trusting local state to stay in sync with the host.
      const saveShowUsed = async next => {
        setBusy(value => ({ ...value, settings: true })); setError('')
        try {
          const result = await timeout(api.saveSettings({ showUsed: next }), '保存设置')
          if (!result?.ok) { setError(result?.message || '设置保存失败'); return }
          setData(value => (value ? { ...value, showUsed: result.showUsed === true } : value))
          await load(true)
        } catch (failure) {
          // Route the failure through the same advice table as every other call: a plugin update that
          // added this method leaves the host holding the previous manifest, and a bare "HTTP 404"
          // reads like a broken plugin rather than "restart DSH".
          const message = failure?.message || String(failure)
          setError('设置保存失败：' + message + (staleHostHint(message) ? `\n${staleHostHint(message)}` : ''))
        } finally {
          setBusy(value => ({ ...value, settings: false }))
        }
      }
      const mutate = async (method, request) => {
        setBusy(value => ({ ...value, form: true })); setError('')
        try {
          const result = await timeout(api[method](request), '保存订阅')
          if (!result.ok) { setError(result.message); return }
          setView('accounts'); setEditing(undefined)
          if (method === 'removeAccount') {
            // Drop the row right away so the list matches the click while the plugin reloads.
            setData(value => value ? {
              ...value,
              accounts: value.accounts.filter(account => account.id !== request.id),
              snapshots: value.snapshots.filter(snapshot => snapshot.accountId !== request.id),
            } : value)
          }
          await settle(600)
          await load(true)
          // Every write reloads the plugin and clears its in-memory snapshot cache, so refreshing
          // only the saved account would leave the rest of the panel empty until each card was
          // clicked by hand. Re-query the whole set for both save and remove.
          await refresh()
        } catch (failure) {
          const message = String(failure?.message || failure)
          const hint = staleHostHint(message)
          setError(`操作未完成：${message}${hint ? ` ${hint}` : ''}`)
        } finally { setBusy(value => ({ ...value, form: false })) }
      }
      const openAdd = () => { setEditing(undefined); setError(''); setFormSeq(seq => seq + 1); setView('form') }
      const openEdit = account => { setEditing(account); setError(''); setFormSeq(seq => seq + 1); setView('form') }
      const accounts = data?.accounts || []
      const snapshots = Object.fromEntries((data?.snapshots || []).map(item => [item.accountId, item]))
      const discovered = (data?.discovered || []).filter(item => !item.imported)
      // Plugin-wide display preference, stored with the accounts and read back on every list. Defaults
      // to the remaining share, which is what every earlier version showed.
      const showUsed = data?.showUsed === true
      const providerKeys = [...new Set(accounts.map(account => account.provider))]
      // A stale filter must not hide every account: fall back to "all" once its provider is gone.
      const effectiveTab = tab === 'all' || providerKeys.includes(tab) ? tab : 'all'
      const shown = effectiveTab === 'all' ? accounts : accounts.filter(account => account.provider === effectiveTab)
      // The tightest window decides a card's urgency; an account with no figures sorts last.
      const worstPercent = account => {
        const values = (snapshots[account.id]?.pools || [])
          .flatMap(pool => (pool.windows || []).map(window => window.remainingPercent))
          .filter(value => typeof value === 'number')
        return values.length ? Math.min(...values) : Number.POSITIVE_INFINITY
      }
      const byPercent = (a, b) => {
        const left = worstPercent(a); const right = worstPercent(b)
        return left === right ? 0 : left - right
      }
      const comparators = {
        default: () => 0,
        low: byPercent,
        high: (a, b) => byPercent(b, a),
        name: (a, b) => a.title.localeCompare(b.title, 'zh-Hans'),
      }
      const ordered = [...shown].sort(comparators[sort] || comparators.default)
      const allFolded = ordered.length > 0 && ordered.every(account => folded[account.id])
      const toggleAllFolded = () => setFolded(value => {
        const next = { ...value }
        for (const account of ordered) { if (allFolded) delete next[account.id]; else next[account.id] = true }
        return next
      })
      const foldOne = id => setFolded(value => ({ ...value, [id]: !value[id] }))
      // A provider's chip reflects the worst outcome among its accounts.
      return h('div', { style: S.root },
        h('header', { style: S.header },
          // The filter strip and the toolbar share one row. The strip takes the free space and scrolls
          // sideways when the segments do not fit; the toolbar keeps its natural width.
          view !== 'form' && accounts.length > 0 && h('div', { style: S.filterRow },
            tabScroll.left && h('div', { style: S.scrollArrow },
              Button({ label: '向左滚动订阅筛选', iconOnly: true, compact: true, onClick: () => scrollTabs(-1) },
                h(Icon, { name: 'left', size: 12 }))),
            h('div', { ref: tabsRef, style: S.tabsScroller, onScroll: syncTabs },
              h('div', { style: S.pills },
                h(Pill, { label: `全部 ${accounts.length}`, active: effectiveTab === 'all', onClick: () => setTab('all') }),
                providerKeys.map(key => h(Pill, {
                  key, label: `${providerNames[key] || key} ${accounts.filter(account => account.provider === key).length}`,
                  active: effectiveTab === key, onClick: () => setTab(key),
                })))),
            tabScroll.right && h('div', { style: S.scrollArrow },
              Button({ label: '向右滚动订阅筛选', iconOnly: true, compact: true, onClick: () => scrollTabs(1) },
                h(Icon, { name: 'right', size: 12 })))),
          h('div', { style: S.headerTools },
            // One button owns both card-wide preferences; the sort half only appears when there is
            // more than one card to order, but the display switch always applies.
            accounts.length > 0 && h(SettingsMenu, {
              key: 'settings', showUsed, sort, showSort: accounts.length > 1,
              onShowUsed: next => { if (next !== showUsed) void saveShowUsed(next) },
              onSort: next => setSort(next),
            }),
            accounts.length > 0 && Button({ label: allFolded ? '全部展开' : '全部折叠', iconOnly: true, compact: true, onClick: toggleAllFolded },
              h(Icon, { name: allFolded ? 'unfold' : 'fold', size: 14 })),
            // Outline like its neighbours. A filled square was the one solid control in a row of
            // outlined icons, which read as a different class of button rather than the primary
            // action — and adding an account is not more "primary" than refreshing one.
            Button({ label: '添加订阅', iconOnly: true, compact: true, disabled: busy.form || view === 'form', onClick: openAdd }, h(Icon, { name: 'plus', size: 14 })),
            accounts.length > 0 && Button({ label: '刷新全部', iconOnly: true, compact: true, disabled: busy.all || busy.form, onClick: () => refresh() },
              h(RefreshIcon, { spinning: busy.all, label: '正在刷新全部账号' })))),
        error && h('div', { style: { ...S.error, display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' } },
          h('span', null, error),
          view === 'accounts' && Button({ label: '重试', compact: true, onClick: () => { setError(''); void load() } }, '重试')),
        view === 'form'
          ? h(AccountForm, { key: `${formSeq}-${editing?.id ?? 'new'}`, initial: editing, snapshot: editing ? snapshots[editing.id] : undefined, busy: busy.form, error, onCancel: () => { setView('accounts'); setEditing(undefined); setError('') }, onSave: request => mutate('saveAccount', request), onRemove: id => mutate('removeAccount', { id }), onProbe: probe, onTest: request => api.testAccount(request) })
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            loading && data === null && h('div', { style: S.loadingBox },
              h(Spinner, { size: 24, label: '正在读取订阅配置' }),
              h('div', null, '正在读取订阅配置…'),
              h('div', { style: S.help }, '首次加载或插件刚重载时会稍慢'),
              Button({ label: '先添加一个订阅', onClick: openAdd }, '+ 先添加一个订阅')),
            !loading && data !== null && accounts.length === 0 && h('div', { style: S.empty },
              h('h2', { style: { ...S.title, fontSize: 14 } }, '还没有订阅账号'),
              h('p', { style: S.help }, '选择供应商后填入 API Key；Kimi 与火山可直接复用本机登录态。'),
              Button({ label: '添加订阅', primary: true, onClick: openAdd }, '+ 添加订阅')),
            shown.length === 0 && accounts.length > 0 && h('div', { style: S.empty }, h('p', { style: { margin: 0 } }, '该供应商下没有账号')),
            ordered.map(account => h(AccountCard, { account, key: account.id, showUsed, snapshot: snapshots[account.id], busy: busy[account.id] || busy.all, onRefresh: refresh, onEdit: openEdit, folded: Boolean(folded[account.id]), onFold: foldOne })),
            discovered.length > 0 && h('section', { style: S.card },
              h('h2', { style: S.title }, '从 DSH 账号导入'),
              h('p', { style: S.help }, '复用 DSH 已配置的凭据引用，不复制密钥。'),
              discovered.map(item => h('div', { style: S.importRow, key: item.route },
                h('div', { style: S.importText },
                  h('div', null, item.title),
                  h('small', { style: S.help }, `${providerNames[item.provider] || item.provider} · ${item.configured ? '已配置凭据' : '未配置凭据'}`)),
                Button({ label: `导入${item.title}`, compact: true, disabled: busy.form, onClick: () => mutate('importAccount', { route: item.route }) }, '导入'))))),
      )
    }
    return {
      inject: ['slots', 'remote', 'sidebarRight', 'sidebarRightTabs', 'layout'],
      async apply(ctx) {
        const remote = createTypertRemoteInfo({
          package: packageName,
          methods: Object.fromEntries(methods.map(name => [`codingPlanQuota/${name}`, {
            service: 'codingPlanQuota',
            invocation: { kind: 'direct' },
            parameters: noArg(name) ? [] : [{ name: 'request', source: 'json', codec: { mode: 'strict', typeSymbol: `Quota#${name}`, create: () => z.looseObject({}), jsonSchema: { type: 'object', additionalProperties: true } }, strictCodec: { mode: 'strict', typeSymbol: `Quota#${name}`, create: () => z.looseObject({}), jsonSchema: { type: 'object', additionalProperties: true } } }],
            result: { mode: 'strict', typeSymbol: `Quota#${name}:result`, create: () => z.looseObject({}), jsonSchema: { type: 'object' } },
          }])),
        }, z)
        await ctx.remote.$mount(remote)
        // `remote.codingPlanQuota` is its own Cordis service: read it inside a fiber that injects it, and
        // re-resolve on every call so a plugin recomposition never leaves the UI holding a withdrawn handle.
        ctx.inject(['remote.codingPlanQuota'], scope => {
          const call = (name, request) => {
            const service = scope.get('remote.codingPlanQuota')
            if (!service) return Promise.reject(new Error('额度服务尚未就绪，请点重试'))
            const invoke = service[name]
            // A rebuilt plugin can hand the UI a proxy that predates a method; saying so beats a
            // bare "is not a function" with no way forward.
            if (typeof invoke !== 'function') {
              const available = Object.keys(service).filter(key => typeof service[key] === 'function')
              const failure = new Error(`远端没有方法 ${name}；现有：${available.join(', ') || '(空)'}。插件可能刚重载，刷新页面即可。`)
              failure.raw = { method: name, available }
              return Promise.reject(failure)
            }
            return invoke.call(service, ...(noArg(name) ? [] : [request])).then(result => {
              if (result && result.ok) return result.value
              // Carry the envelope so the panel can show exactly what the host said.
              const failure = new Error(result?.error?.message || result?.message || 'Remote request failed')
              failure.raw = result
              failure.code = result?.error?.code
              throw failure
            })
          }
          const api = Object.fromEntries(methods.map(name => [name, request => call(name, request)]))
          // The content is a docked right-sidebar tab, like the Terminal: it sits beside the
          // conversation instead of replacing it. The left-menu row is only a launcher — see
          // QuotaLauncher, which hands off to the dock and puts the centre column back.
          scope.effect(() => scope.sidebarRightTabs.register({
            id: packageName, kind, title: () => PANEL_TITLE,
            guide: [{ id: 'quota', order: 15, title: () => PANEL_TITLE, description: () => '查看各订阅的剩余用量', icon: QuotaIcon }],
          }), 'subscription-quota: tab')
          // The tab strip shows the title captured when the tab was placed and persists it with the
          // session, so a tab opened under an older build kept reading "额度". A title seat keyed by
          // the type's own id is selected instead and renders the current name live.
          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
            name: 'sidebar.right.pane.tab.title', key: packageName,
          }, TabTitle)), 'subscription-quota: tab title')
          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab', key: packageName, inject: () => ({ api }),
          }, App)), 'subscription-quota: tab body')
          scope.effect(() => scope.slots.inject('sidebar.panellist', () => scope.slots.register({
            name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => PANEL_TITLE,
          }, QuotaIcon)), 'subscription-quota: menu row')
          // A panel row always selects its `main` entry, so this one must exist; it immediately
          // opens the dock and returns the centre column to the conversation.
          scope.effect(() => scope.slots.inject('main', () => scope.slots.register({
            name: 'main', key: PANEL_ID,
            inject: () => ({
              openDock: () => scope.sidebarRight.openTab(kind),
              goBack: () => scope.layout.selectPanel(null),
            }),
          }, QuotaLauncher)), 'subscription-quota: menu handoff')
        })
      },
    }
  },
})
