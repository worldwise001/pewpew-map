'use strict';
// panel-head.js: the one header every side pane shares: [back] [name, with the type chips and a subtitle under it] [close]. It sits in
// #panel (index.html), pinned while the body scrolls. A pane still writes its own <h2>title<span class="tag">type</span></h2> and an
// optional <div class="sub"> as the first things in #panel-body (panelHtml does, so do the hand-written ones); this takes them out of the
// body as soon as they are written and puts them in the header, so there is exactly one and a new pane gets it for free.
// The back button and its history are panel.js (panelView, panelBack); close is interaction.js; the text is built by lib.js (paneHeaderHtml).
const pheadText = $('#ptext');
function hoistPaneHead() {
  const body = $('#panel-body'), first = body.firstElementChild;
  if (!first) return;
  if (first.tagName !== 'H2') {
    if (first.classList.contains('empty')) return;   // "loading...": keep the title of what is being opened
    return setPaneHead({ title: 'Details' });
  }
  const sub = first.nextElementSibling && first.nextElementSibling.classList.contains('sub') ? first.nextElementSibling : null;
  const tags = [...first.querySelectorAll('.tag')], copy = first.cloneNode(true);
  copy.querySelectorAll('.tag').forEach((t) => t.remove());
  setPaneHead({ title: copy.textContent, tags: tags.map((t) => t.textContent), sub: sub ? sub.textContent : '' });
  first.remove(); if (sub) sub.remove();
  paneHeadWatch.takeRecords();   // the removals above are not a new pane: do not look at them
}
function setPaneHead(parts) {
  const html = paneHeaderHtml(parts, esc);
  if (pheadText.innerHTML !== html) pheadText.innerHTML = html;   // unchanged on the 1 s refresh: nothing is touched
}
const paneHeadWatch = new MutationObserver(hoistPaneHead);
paneHeadWatch.observe($('#panel-body'), { childList: true });
