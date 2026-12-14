// PostShelf landing page: mobile menu, scroll reveals, the word-by-word tagline, the current section in the nav, and
// copy buttons. No network requests, no storage.
(() => {
  'use strict';
  const root = document.documentElement;
  root.classList.add('js');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Mobile menu: a full-height panel whose links arrive one after another (60 ms apart, 400 ms at most in all).
  const toggle = document.querySelector('.menu-toggle');
  const menu = document.getElementById('mobile-menu');
  if (toggle && menu) {
    const items = [...menu.querySelectorAll('li')];
    const step = Math.min(60, 400 / Math.max(items.length, 1));
    items.forEach((li, i) => { li.style.transitionDelay = `${Math.round(i * step)}ms`; });
    let closeTimer = 0;
    const setOpen = (open) => {
      clearTimeout(closeTimer);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      document.body.classList.toggle('menu-open', open);
      // The rest of the page cannot be reached while the menu covers it.
      for (const el of document.querySelectorAll('main, footer')) el.inert = open;
      if (open) {
        menu.hidden = false;
        // Only if it is still open two frames later: a quick close must not leave it marked open.
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (toggle.getAttribute('aria-expanded') === 'true') menu.classList.add('is-open');
        }));
      } else {
        menu.classList.remove('is-open');
        closeTimer = setTimeout(() => { menu.hidden = true; }, 300);
      }
    };
    toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') { setOpen(false); toggle.focus(); }
    });
    window.matchMedia('(min-width: 860px)').addEventListener('change', (e) => { if (e.matches) setOpen(false); });
  }

  // Sections rise and fade in once, the first time they come into view.
  const reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-visible');
        io.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -10% 0px', threshold: 0.1 });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-visible'));
  }

  // Tagline: each word goes from a muted tone to full colour as it crosses a line 60% down the screen, in reading
  // order. With reduced motion it shows at full colour straight away.
  const tagline = document.querySelector('[data-words]');
  if (tagline) {
    const walker = document.createTreeWalker(tagline, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const node of texts) {
      const frag = document.createDocumentFragment();
      for (const part of node.textContent.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.append(part); continue; }
        const span = document.createElement('span');
        span.className = 'word';
        span.textContent = part;
        frag.append(span);
      }
      node.replaceWith(frag);
    }
    const words = [...tagline.querySelectorAll('.word')];
    if (reduceMotion.matches || !('IntersectionObserver' in window)) {
      words.forEach((w) => w.classList.add('is-lit'));
    } else {
      let lit = 0;
      const wordIo = new IntersectionObserver((entries) => {
        let n = 0; // words lit in this callback, stepped 60 ms apart so they still arrive one at a time
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = words.indexOf(entry.target);
          // Light every word up to this one, so the order holds. Words on one line cross together.
          for (; lit <= index; lit++, n++) {
            const w = words[lit];
            w.style.transitionDelay = `${n * 60}ms`;
            w.classList.add('is-lit');
            wordIo.unobserve(w);
          }
        }
      }, { rootMargin: '0px 0px -40% 0px', threshold: 1 });
      words.forEach((w) => wordIo.observe(w));
    }
  }

  // The nav marks the section you are reading.
  const navLinks = [...document.querySelectorAll('.nav-links a')];
  const sections = navLinks.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  if (sections.length && 'IntersectionObserver' in window) {
    const visible = new Map();
    const navIo = new IntersectionObserver((entries) => {
      for (const entry of entries) visible.set(entry.target.id, entry.isIntersecting);
      const current = sections.find((s) => visible.get(s.id));
      for (const a of navLinks) {
        if (current && a.getAttribute('href') === `#${current.id}`) a.setAttribute('aria-current', 'location');
        else a.removeAttribute('aria-current');
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach((s) => navIo.observe(s));
  }

  // Copy buttons on the code blocks.
  for (const button of document.querySelectorAll('[data-copy]')) {
    let resetTimer = 0;
    const status = document.getElementById(button.getAttribute('aria-describedby'));
    const show = (label, message, state) => {
      clearTimeout(resetTimer);
      button.textContent = label;
      button.dataset.state = state;
      if (status) status.textContent = message;
      resetTimer = setTimeout(() => {
        button.textContent = 'Copy';
        delete button.dataset.state;
        if (status) status.textContent = '';
      }, 2000);
    };
    button.addEventListener('click', async () => {
      const source = document.getElementById(button.dataset.copy);
      if (!source) return;
      try {
        await navigator.clipboard.writeText(source.textContent);
        show('Copied', 'Commands copied', 'done');
      } catch {
        // No clipboard access (an insecure context or a refused permission): select the text so it can be copied.
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        show('Selected', 'Copying is not available here. The commands are selected, so copy them with your keyboard.', 'error');
      }
    });
  }
})();
