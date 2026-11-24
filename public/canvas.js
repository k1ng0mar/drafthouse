/* Drafthouse canvas runtime — injected into the artifact iframe.
 * Handles: element picking for comments, direct text editing, override styles. */
(function () {
  'use strict';
  if (window.__dhRuntime) return;
  window.__dhRuntime = true;

  var mode = 'view';
  var hovered = null;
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
    hovered = el;
    try { moveHighlight(el); } catch (_) {}
  }, true);

  document.addEventListener('click', function (e) {
    if (mode !== 'select') return;
    e.preventDefault();
    e.stopPropagation();
    var el = e.target;
    if (!el || el.id === '__dh_highlight') return;
    if (selected) selected.style.outline = '';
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
    if (e.key === 'Escape') {
      parent.postMessage(JSON.stringify({ type: 'dh-escape' }), '*');
    }
  });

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
      fullHTML: document.documentElement.outerHTML,
    }), '*');
  }, true);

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
      document.body.style.cursor = mode === 'select' ? 'crosshair' : '';
      hideHighlight();
      enableTextEdit(mode === 'edit');
    } else if (msg.type === 'dh-props') {
      applyProps(msg.values || {});
    } else if (msg.type === 'dh-overrides') {
      applyOverrides(msg.vars || {});
    }
  });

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

  parent.postMessage(JSON.stringify({ type: 'dh-ready' }), '*');
})();
