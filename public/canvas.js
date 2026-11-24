/* Drafthouse canvas runtime — injected into the artifact iframe.
 * Handles: element picking for comments, direct text editing, override styles. */
(function () {
  'use strict';
  if (window.__dhRuntime) return;
  window.__dhRuntime = true;

  var mode = 'view';
  var selected = null;
  var highlight = null;
  var styleEl = null;

  function buildSelector(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    var parts = [];
    var node = el;
    var depth = 0;
    while (node && node.nodeType === 1 && node.tagName !== 'HTML' && depth < 5) {
      var seg = node.tagName.toLowerCase().replace(/^svg$/, 'svg');
      if (node.parentNode && node.parentNode.children.length > 1) {
        var idx = 1;
        var sib = node;
        while ((sib = sib.previousElementSibling)) idx++;
        seg += ':nth-of-type(' + idx + ')';
      }
      parts.unshift(seg);
      node = node.parentNode;
      depth++;
    }
    return parts.join(' > ');
  }

  function ensureHighlight() {
    if (highlight) return highlight;
    highlight = document.createElement('div');
    highlight.id = '__dh_highlight';
    highlight.style.cssText =
      'position:absolute;pointer-events:none;z-index:2147483646;' +
      'outline:2px solid #d9622b;outline-offset:2px;border-radius:2px;' +
      'background:rgba(217,98,43,0.08);transition:outline 60ms;';
    document.documentElement.appendChild(highlight);
    return highlight;
  }

  function moveHighlight(el) {
    var h = ensureHighlight();
    var r = el.getBoundingClientRect();
    h.style.display = 'block';
    h.style.left = r.left + window.scrollX + 'px';
    h.style.top = r.top + window.scrollY + 'px';
    h.style.width = r.width + 'px';
    h.style.height = r.height + 'px';
  }

  function hideHighlight() {
    if (highlight) highlight.style.display = 'none';
  }

  document.addEventListener('mousemove', function (e) {
    if (mode !== 'select') return;
    var el = e.target;
    if (!el || el.id === '__dh_highlight') return;
    try { moveHighlight(el); } catch (_) {}
  }, true);

  document.addEventListener('click', function (e) {
    if (mode === 'arrange') { e.preventDefault(); e.stopPropagation(); return; }
    if (mode !== 'select') return;
    e.preventDefault();
    e.stopPropagation();
    var el = e.target;
    if (!el || el.id === '__dh_highlight') return;
    selected = el;
    parent.postMessage(JSON.stringify({
      type: 'dh-selected',
      selector: buildSelector(el),
      outerHTML: el.outerHTML.slice(0, 2000),
      label: el.tagName.toLowerCase() +
        (el.id ? '#' + el.id : '') +
        (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''),
    }), '*');
  }, true);

  document.addEventListener('keydown', function (e) {
    // In arrange, Escape only deselects (handled there); elsewhere it leaves the mode.
    if (e.key === 'Escape' && mode !== 'arrange') {
      parent.postMessage(JSON.stringify({ type: 'dh-escape' }), '*');
    }
  });

  /* The document as the user's design, without anything the studio added:
   * runtime script, highlight and arrange overlays, live override styles,
   * edit attributes. Every save goes through this. */
  function cleanHTML() {
    var root = document.documentElement.cloneNode(true);
    var drop = root.querySelectorAll('#__dh_highlight, #__dh_arrange, #__dh_runtime, #__dh_overrides, #__dh_knobs, #__dh_guides');
    for (var i = 0; i < drop.length; i++) drop[i].parentNode.removeChild(drop[i]);
    // Older saves baked the runtime in without an id.
    var scripts = root.querySelectorAll('script');
    for (var s = 0; s < scripts.length; s++) if (/^\s*\/\* Drafthouse canvas runtime/.test(scripts[s].textContent)) scripts[s].parentNode.removeChild(scripts[s]);
    var ed = root.querySelectorAll('[contenteditable], [data-dh-editable], [data-dh-sel]');
    for (var j = 0; j < ed.length; j++) {
      ed[j].removeAttribute('contenteditable');
      ed[j].removeAttribute('data-dh-editable');
      ed[j].removeAttribute('data-dh-sel');
    }
    var body = root.querySelector('body');
    if (body && body.style.cursor) { body.style.cursor = ''; if (!body.getAttribute('style')) body.removeAttribute('style'); }
    return '<!DOCTYPE html>\n' + root.outerHTML;
  }

  /* Direct text editing */
  function enableTextEdit(on) {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (!n.textContent.trim()) return NodeFilter.FILTER_REJECT;
        var p = n.parentNode;
        if (!p || p.nodeName === 'SCRIPT' || p.nodeName === 'STYLE') return NodeFilter.FILTER_REJECT;
        if (p.children.length > 0) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (n) {
      var p = n.parentNode;
      if (on) {
        p.setAttribute('contenteditable', 'true');
        p.dataset.dhEditable = '1';
      } else if (p.dataset && p.dataset.dhEditable) {
        p.removeAttribute('contenteditable');
        delete p.dataset.dhEditable;
      }
    });
  }

  document.addEventListener('blur', function (e) {
    if (mode !== 'edit') return;
    var el = e.target;
    if (!el || !el.getAttribute || !el.getAttribute('contenteditable')) return;
    parent.postMessage(JSON.stringify({
      type: 'dh-text-edited',
      text: el.textContent.trim(),
      fullHTML: cleanHTML(),
    }), '*');
  }, true);

  /* Arrange: drag to move, handles to resize, align within the parent.
   * Moves use the CSS `translate` property and sizes use width/height, both
   * inline, so the layout around the element is untouched and the change is
   * plain CSS in the saved file. */
  var arr = { el: null, box: null, guides: null, drag: null, undo: [] };
  var HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  function arrangeTarget(el) {
    if (!el || el === document.body || el === document.documentElement) return null;
    if (el.closest && el.closest('#__dh_arrange, #__dh_highlight, #__dh_guides')) return null;
    // Inline bits of a text run move with their block.
    while (el && el !== document.body && /^(SPAN|EM|STRONG|B|I|SMALL|SUP|SUB|MARK|ABBR|CODE|BR)$/.test(el.tagName)) el = el.parentElement;
    if (el && el.tagName && el.tagName.toLowerCase() === 'path') el = el.closest('svg') || el;
    return el && el !== document.body ? el : null;
  }

  function readTranslate(el) {
    var t = el.style.translate || '';
    var m = t.match(/(-?[\d.]+)px(?:\s+(-?[\d.]+)px)?/);
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2] || 0) } : { x: 0, y: 0 };
  }

  function setTranslate(el, x, y) {
    x = Math.round(x); y = Math.round(y);
    if (!x && !y) el.style.removeProperty('translate');
    else el.style.translate = x + 'px ' + y + 'px';
  }

  function ensureBox() {
    if (arr.box) return arr.box;
    var box = document.createElement('div');
    box.id = '__dh_arrange';
    box.style.cssText = 'position:absolute;z-index:2147483647;outline:1.5px solid #2f6fde;cursor:move;box-sizing:border-box;touch-action:none;';
    HANDLES.forEach(function (h) {
      var k = document.createElement('div');
      k.dataset.h = h;
      var pos = { n: 'top:-5px;left:calc(50% - 5px);cursor:ns-resize', s: 'bottom:-5px;left:calc(50% - 5px);cursor:ns-resize',
        e: 'right:-5px;top:calc(50% - 5px);cursor:ew-resize', w: 'left:-5px;top:calc(50% - 5px);cursor:ew-resize',
        nw: 'left:-5px;top:-5px;cursor:nwse-resize', se: 'right:-5px;bottom:-5px;cursor:nwse-resize',
        ne: 'right:-5px;top:-5px;cursor:nesw-resize', sw: 'left:-5px;bottom:-5px;cursor:nesw-resize' }[h];
      k.style.cssText = 'position:absolute;width:10px;height:10px;background:#fff;border:1.5px solid #2f6fde;border-radius:2px;box-sizing:border-box;' + pos;
      box.appendChild(k);
    });
    var tag = document.createElement('div');
    tag.className = '__dh_size';
    tag.style.cssText = 'position:absolute;left:0;top:100%;margin-top:6px;font:11px/1.4 ui-monospace,monospace;background:#2f6fde;color:#fff;padding:1px 6px;border-radius:3px;white-space:nowrap;pointer-events:none;';
    box.appendChild(tag);
    box.addEventListener('pointerdown', startDrag);
    document.documentElement.appendChild(box);
    arr.box = box;
    return box;
  }

  function ensureGuides() {
    if (arr.guides) return arr.guides;
    var g = document.createElement('div');
    g.id = '__dh_guides';
    g.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none;';
    document.documentElement.appendChild(g);
    arr.guides = g;
    return g;
  }

  function drawGuides(lines) {
    var g = ensureGuides();
    g.textContent = '';
    (lines || []).forEach(function (l) {
      var d = document.createElement('div');
      d.style.cssText = 'position:absolute;background:#e0438f;' + (l.v
        ? 'left:' + l.at + 'px;top:' + l.from + 'px;width:1px;height:' + (l.to - l.from) + 'px'
        : 'top:' + l.at + 'px;left:' + l.from + 'px;height:1px;width:' + (l.to - l.from) + 'px');
      g.appendChild(d);
    });
  }

  function placeBox() {
    if (!arr.el || !arr.box) return;
    var r = arr.el.getBoundingClientRect();
    var b = arr.box;
    b.style.display = 'block';
    b.style.left = r.left + window.scrollX + 'px';
    b.style.top = r.top + window.scrollY + 'px';
    b.style.width = r.width + 'px';
    b.style.height = r.height + 'px';
    var t = readTranslate(arr.el);
    b.querySelector('.__dh_size').textContent = Math.round(r.width) + ' × ' + Math.round(r.height) + (t.x || t.y ? '   moved ' + Math.round(t.x) + ', ' + Math.round(t.y) : '');
  }

  function selectArrange(el) {
    if (arr.el) arr.el.removeAttribute('data-dh-sel');
    arr.el = el;
    if (!el) {
      if (arr.box) arr.box.style.display = 'none';
      drawGuides([]);
      parent.postMessage(JSON.stringify({ type: 'dh-arrange-cleared' }), '*');
      return;
    }
    el.setAttribute('data-dh-sel', '1');
    ensureBox();
    placeBox();
    parent.postMessage(JSON.stringify({
      type: 'dh-arrange-selected',
      label: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : ''),
    }), '*');
  }

  function remember(el) {
    arr.undo.push({ el: el, style: el.getAttribute('style') });
    if (arr.undo.length > 60) arr.undo.shift();
  }

  function commit() {
    placeBox();
    parent.postMessage(JSON.stringify({ type: 'dh-arranged', fullHTML: cleanHTML() }), '*');
  }

  /* Edges and centres an element snaps to: its parent's content box and its siblings. */
  function snapTargets(el) {
    var p = el.parentElement || document.body;
    var pr = p.getBoundingClientRect();
    var ps = getComputedStyle(p);
    var xs = [pr.left + parseFloat(ps.paddingLeft), pr.right - parseFloat(ps.paddingRight), (pr.left + pr.right) / 2];
    var ys = [pr.top + parseFloat(ps.paddingTop), pr.bottom - parseFloat(ps.paddingBottom), (pr.top + pr.bottom) / 2];
    var kids = p.children;
    for (var i = 0; i < kids.length && i < 40; i++) {
      if (kids[i] === el || kids[i].id === '__dh_arrange') continue;
      var r = kids[i].getBoundingClientRect();
      if (!r.width) continue;
      xs.push(r.left, r.right); ys.push(r.top, r.bottom);
    }
    return { xs: xs, ys: ys, pr: pr };
  }

  function startDrag(e) {
    if (!arr.el || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    var el = arr.el;
    var cs = getComputedStyle(el);
    remember(el);
    var r = el.getBoundingClientRect();
    arr.drag = {
      handle: e.target.dataset && e.target.dataset.h || null,
      x0: e.clientX, y0: e.clientY,
      t0: readTranslate(el),
      w0: r.width, h0: r.height, r0: r,
      boxSizing: cs.boxSizing,
      padX: parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth),
      padY: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth),
      snap: snapTargets(el),
      moved: false,
    };
    arr.box.setPointerCapture(e.pointerId);
    arr.box.addEventListener('pointermove', onDrag);
    arr.box.addEventListener('pointerup', endDrag, { once: true });
    // A cancelled pointer (touch scroll, lost capture) ends the drag too.
    arr.box.addEventListener('pointercancel', endDrag, { once: true });
  }

  function snapAxis(values, targets, threshold) {
    var best = null;
    values.forEach(function (v, i) {
      targets.forEach(function (t) {
        var d = t - v;
        if (Math.abs(d) <= threshold && (!best || Math.abs(d) < Math.abs(best.d))) best = { d: d, at: t, i: i };
      });
    });
    return best;
  }

  function onDrag(e) {
    var d = arr.drag;
    if (!d) return;
    var dx = e.clientX - d.x0;
    var dy = e.clientY - d.y0;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
    d.moved = true;
    var el = arr.el;
    var lines = [];
    if (!d.handle) {
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (!e.altKey) {
        var L = d.r0.left + dx, T = d.r0.top + dy;
        var sx = snapAxis([L, L + d.w0 / 2, L + d.w0], d.snap.xs, 6);
        var sy = snapAxis([T, T + d.h0 / 2, T + d.h0], d.snap.ys, 6);
        if (sx) { dx += sx.d; lines.push({ v: true, at: sx.at + window.scrollX, from: Math.min(d.snap.pr.top, T) + window.scrollY - 20, to: Math.max(d.snap.pr.bottom, T + d.h0) + window.scrollY + 20 }); }
        if (sy) { dy += sy.d; lines.push({ v: false, at: sy.at + window.scrollY, from: Math.min(d.snap.pr.left, L) + window.scrollX - 20, to: Math.max(d.snap.pr.right, L + d.w0) + window.scrollX + 20 }); }
      }
      setTranslate(el, d.t0.x + dx, d.t0.y + dy);
    } else {
      var h = d.handle;
      var w = d.w0, ht = d.h0, tx = d.t0.x, ty = d.t0.y;
      if (/e/.test(h)) w = d.w0 + dx;
      if (/w/.test(h)) { w = d.w0 - dx; tx = d.t0.x + dx; }
      if (/s/.test(h)) ht = d.h0 + dy;
      if (/n/.test(h)) { ht = d.h0 - dy; ty = d.t0.y + dy; }
      if (e.shiftKey && h.length === 2) {
        var k = Math.max(w / d.w0, ht / d.h0);
        var nw = d.w0 * k, nh = d.h0 * k;
        if (/w/.test(h)) tx = d.t0.x - (nw - d.w0);
        if (/n/.test(h)) ty = d.t0.y - (nh - d.h0);
        w = nw; ht = nh;
      }
      w = Math.max(8, w); ht = Math.max(8, ht);
      var cw = d.boxSizing === 'border-box' ? w : w - d.padX;
      var ch = d.boxSizing === 'border-box' ? ht : ht - d.padY;
      if (/[ew]/.test(h)) { el.style.width = Math.round(cw) + 'px'; el.style.maxWidth = 'none'; el.style.flexShrink = '0'; }
      if (/[ns]/.test(h)) { el.style.height = Math.round(ch) + 'px'; el.style.maxHeight = 'none'; }
      if (/[nw]/.test(h)) setTranslate(el, tx, ty);
    }
    drawGuides(lines);
    placeBox();
  }

  function endDrag() {
    if (!arr.drag) return; // pointerup and pointercancel both end a drag; run once
    arr.box.removeEventListener('pointermove', onDrag);
    arr.box.removeEventListener('pointerup', endDrag);
    arr.box.removeEventListener('pointercancel', endDrag);
    var moved = arr.drag && arr.drag.moved;
    arr.drag = null;
    drawGuides([]);
    if (moved) commit(); else arr.undo.pop();
  }

  /* Align the selection inside its parent's content box. */
  function align(how) {
    var el = arr.el;
    if (!el) return;
    remember(el);
    var p = el.parentElement || document.body;
    var pr = p.getBoundingClientRect();
    var ps = getComputedStyle(p);
    var inner = {
      left: pr.left + parseFloat(ps.paddingLeft) + parseFloat(ps.borderLeftWidth),
      right: pr.right - parseFloat(ps.paddingRight) - parseFloat(ps.borderRightWidth),
      top: pr.top + parseFloat(ps.paddingTop) + parseFloat(ps.borderTopWidth),
      bottom: pr.bottom - parseFloat(ps.paddingBottom) - parseFloat(ps.borderBottomWidth),
    };
    var r = el.getBoundingClientRect();
    var t = readTranslate(el);
    var dx = 0, dy = 0;
    if (how === 'left') dx = inner.left - r.left;
    if (how === 'hcenter') dx = (inner.left + inner.right) / 2 - (r.left + r.width / 2);
    if (how === 'right') dx = inner.right - r.right;
    if (how === 'top') dy = inner.top - r.top;
    if (how === 'vcenter') dy = (inner.top + inner.bottom) / 2 - (r.top + r.height / 2);
    if (how === 'bottom') dy = inner.bottom - r.bottom;
    setTranslate(el, t.x + dx, t.y + dy);
    commit();
  }

  function resetArrange() {
    var el = arr.el;
    if (!el) return;
    remember(el);
    ['translate', 'width', 'height', 'max-width', 'max-height', 'flex-shrink'].forEach(function (k) { el.style.removeProperty(k); });
    if (!el.getAttribute('style')) el.removeAttribute('style');
    commit();
  }

  function undoArrange() {
    var last = arr.undo.pop();
    if (!last) return;
    if (last.style == null) last.el.removeAttribute('style'); else last.el.setAttribute('style', last.style);
    if (!arr.el || arr.el !== last.el) selectArrange(last.el);
    commit();
  }

  document.addEventListener('pointerdown', function (e) {
    if (mode !== 'arrange') return;
    if (e.target.closest && e.target.closest('#__dh_arrange')) return;
    e.preventDefault();
    selectArrange(arrangeTarget(e.target));
  }, true);

  document.addEventListener('keydown', function (e) {
    if (mode !== 'arrange') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undoArrange(); return; }
    if (!arr.el) return;
    var step = e.shiftKey ? 10 : 1;
    var k = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (k) {
      e.preventDefault();
      remember(arr.el);
      var t = readTranslate(arr.el);
      setTranslate(arr.el, t.x + k[0], t.y + k[1]);
      clearTimeout(arr.nudge);
      placeBox();
      arr.nudge = setTimeout(commit, 400);
    } else if (e.key === 'Escape') {
      selectArrange(null);
    } else if (e.key === 'Tab') {
      // Walk up to the parent: the usual way to grab a container.
      e.preventDefault();
      var up = arrangeTarget(arr.el.parentElement);
      if (up) selectArrange(up);
    }
  });

  window.addEventListener('resize', placeBox);
  window.addEventListener('scroll', placeBox, true);

  /* Overrides (slider adjustments) */
  function applyOverrides(vars) {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = '__dh_overrides';
      document.head.appendChild(styleEl);
    }
    var rules = [];
    if (vars.fontScale && vars.fontScale !== 1) rules.push('html { font-size: ' + Math.round(16 * vars.fontScale) + 'px; }');
    if (vars.hue) rules.push('body { filter: hue-rotate(' + vars.hue + 'deg); }');
    if (vars.radius != null && vars.radius !== '' && vars.radius >= 0) rules.push('* { border-radius: ' + vars.radius + 'px !important; }');
    if (vars.width && vars.width > 0) rules.push('body > * { max-width: ' + vars.width + 'ch !important; margin-left: auto !important; margin-right: auto !important; }');
    styleEl.textContent = rules.join('\n');
  }

  window.addEventListener('message', function (e) {
    var msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.type === 'dh-mode') {
      mode = msg.mode;
      document.body.style.cursor = mode === 'select' ? 'crosshair' : mode === 'arrange' ? 'default' : '';
      hideHighlight();
      enableTextEdit(mode === 'edit');
      // Leaving arrange: its edits were saved as a version, so they are no
      // longer something Ctrl+Z inside the frame should revert.
      if (mode !== 'arrange') { selectArrange(null); arr.undo = []; }
    } else if (msg.type === 'dh-align') {
      align(msg.how);
    } else if (msg.type === 'dh-arrange-reset') {
      resetArrange();
    } else if (msg.type === 'dh-arrange-undo') {
      undoArrange();
    } else if (msg.type === 'dh-knobs') {
      applyKnobs(msg.values || {});
    } else if (msg.type === 'dh-props') {
      applyProps(msg.values || {});
    } else if (msg.type === 'dh-overrides') {
      applyOverrides(msg.vars || {});
    }
  });

  /* Knobs: design-specific sliders. Each one is a CSS custom property the
   * design reads, so setting it on :root changes the page live. */
  var knobEl = null;
  function applyKnobs(values) {
    if (!knobEl) {
      knobEl = document.createElement('style');
      knobEl.id = '__dh_knobs';
      document.head.appendChild(knobEl);
    }
    var decl = [];
    Object.keys(values).forEach(function (k) {
      if (!/^--[\w-]+$/.test(k)) return;
      var v = String(values[k]);
      if (/[;{}<>]/.test(v)) return;
      decl.push(k + ': ' + v + ' !important;');
    });
    knobEl.textContent = decl.length ? ':root { ' + decl.join(' ') + ' }' : '';
    placeBox();
  }

  /**
   * Props: the artifact declares its editable fields and binds them in the
   * markup, so a text change never needs a model round-trip.
   */
  function applyProps(values) {
    var byKey = {};
    [].forEach.call(document.querySelectorAll('[data-prop]'), function (el) {
      var k = el.getAttribute('data-prop');
      if (values[k] === undefined) return;
      el.textContent = values[k];
    });
    [].forEach.call(document.querySelectorAll('[data-prop-href]'), function (el) {
      var k = el.getAttribute('data-prop-href');
      if (values[k] === undefined) return;
      el.setAttribute('href', values[k]);
    });
    [].forEach.call(document.querySelectorAll('[data-prop-if]'), function (el) {
      var k = el.getAttribute('data-prop-if');
      if (values[k] === undefined) return;
      var on = values[k] === true || values[k] === 'true' || values[k] === 1 || values[k] === '1';
      el.hidden = !on;
    });
  }

})();
