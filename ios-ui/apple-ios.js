/* ==========================================================================
   Gofer Apple iOS 18 UI & High-FPS Async Preload Engine (v3)
   1) PWA meta tags, iOS Dark/Light toggle, iOS Mobile Bottom Tab Bar
   2) Body page-class tagging (eliminates CSS :has() invalidation overhead)
   3) Split-button unification (.ios-split-btn)
   4) Sidebar sub-accounts:
      - Default COLLAPSED on load (unified folder stays expanded)
      - Click left side -> open that account's Inbox (without expanding)
      - Click right chevron -> expand / collapse that account's folders
   5) VirtualMailList High-FPS Smooth Scroll & Proactive Async Preloading:
      - Hysteresis sliding-window buffer (eliminates per-frame DOM thrashing)
      - Eliminates forced synchronous scrollTop reflow during scroll
      - Deferred HTMX processing with instant click-through capture guard
      - Proactive silent background chunk preloading (zero 500ms skeleton stops!)
      - Expanded in-memory chunk cache (chunkBuffer=10) so scrolling back up is instant
      - Suppresses competing background table-view fetches while dragging
   ========================================================================== */
(function () {
  if (window.__goferIosUiInit) return;
  window.__goferIosUiInit = true;

  var PRACTICAL_THEME_KEY = 'gofer_ios_practical_theme_v1';
  var EXPANDED_STORAGE_KEY = 'gofer_ios_expanded_accounts_v1';
  var DESKTOP_HINT_DISMISSED_KEY = 'gofer_ios_desktop_hint_dismissed_v1';
  var rIC = window.requestIdleCallback || function (fn) { return setTimeout(fn, 48); };
  var lastAppliedRootPx = 0;
  var suppressThemeChangeReset = false;

  function readPracticalPreference() {
    try {
      return localStorage.getItem(PRACTICAL_THEME_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function isPracticalActive() {
    return !!(document.documentElement && document.documentElement.getAttribute('data-ios-theme') === 'practical');
  }

  function applyPracticalRootAttr(enabled) {
    var html = document.documentElement;
    if (!html) return;
    if (enabled) {
      html.setAttribute('data-ios-theme', 'practical');
    } else {
      html.removeAttribute('data-ios-theme');
    }
  }

  // Sync attribute immediately on script evaluation
  applyPracticalRootAttr(readPracticalPreference());
  // Clear legacy dark override that conflicted with Gofer's native Light/Dark toggle
  try { localStorage.removeItem('gofer_ios_dark_override'); } catch (e) {}

  /* ========================================================================
     Dynamic Viewport & DPI Scale Engine (Honor Magic 6 / Flagship Mobile)
     - Native mobile viewport (< 560px): fluid 15.5px–17.5px rem (CSS clamp)
     - Phone trapped in Chrome "Desktop Site" (700–1023px portrait touch):
       automatically computes exact ratio (innerWidth / physicalPhoneWidth)
       and scales root rem so Gofer's VirtualMailList (5.25rem) & all UI
       render at 1:1 native Apple Mail proportions without CSS zoom bugs!
     ======================================================================== */
  function syncVirtualListRowMetrics() {
    var scrollEl = document.getElementById('mail-list-scroll');
    var vml = scrollEl && scrollEl._virtualMailList;
    if (!vml) return;
    var rootPx = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    var isSmall = window.matchMedia && window.matchMedia('(max-width: 1023.98px)').matches;
    var rowRem;
    if (isPracticalActive()) {
      rowRem = vml.viewMode === 'table' ? 2.75 : (isSmall ? 5.5 : 7.0625);
    } else {
      rowRem = vml.viewMode === 'table' ? 2.75 : (typeof vml._iosOrigItemRem === 'number' ? vml._iosOrigItemRem : (isSmall ? 5.25 : 6.75));
    }
    var nextItemH = Math.round(rowRem * rootPx);
    var nextSubH = Math.round((vml.viewMode === 'table' ? 2 : 3) * rootPx);
    if (nextItemH > 0 && Math.abs((vml.itemHeight || 0) - nextItemH) >= 2) {
      vml.itemHeight = nextItemH;
      vml.subItemHeight = nextSubH;
      if (typeof vml._rebuildOffsets === 'function') {
        vml._offsets = null;
        vml._rebuildOffsets();
      }
      if (vml.itemsContainer && typeof vml.totalHeight === 'function') {
        vml.itemsContainer.style.height = vml.totalHeight() + 'px';
      }
      vml.prevFirst = null;
      vml.prevLast = null;
      if (typeof vml.render === 'function') vml.render();
    }
  }

  function mountDesktopModeHint(show) {
    var existing = document.getElementById('ios-desktop-mode-banner');
    if (!show) {
      if (existing) existing.remove();
      return;
    }
    try {
      if (sessionStorage.getItem(DESKTOP_HINT_DISMISSED_KEY) === '1') return;
    } catch (e) {}
    if (existing || !document.body) return;
    var bar = document.createElement('div');
    bar.id = 'ios-desktop-mode-banner';
    bar.className = 'ios-desktop-mode-banner';
    bar.innerHTML =
      '<span>已为「桌面版网站」自动放大比例 · 关闭 Chrome「桌面版网站」体验更佳</span>' +
      '<button type="button" aria-label="关闭提示">知道了</button>';
    bar.querySelector('button').addEventListener('click', function () {
      bar.remove();
      try { sessionStorage.setItem(DESKTOP_HINT_DISMISSED_KEY, '1'); } catch (e) {}
    });
    document.body.appendChild(bar);
  }

  function applyDynamicViewportScale() {
    var html = document.documentElement;
    if (!html) return;
    if (!isPracticalActive()) {
      var hadDesktop = html.classList.contains('ios-phone-desktop-mode');
      html.classList.remove('ios-phone-desktop-mode');
      html.style.removeProperty('--ios-vp-scale');
      html.style.removeProperty('font-size');
      if (hadDesktop || lastAppliedRootPx !== 0) {
        lastAppliedRootPx = 0;
        requestAnimationFrame(syncVirtualListRowMetrics);
      }
      mountDesktopModeHint(false);
      return;
    }
    var vw = window.innerWidth || html.clientWidth || 0;
    var vh = window.innerHeight || html.clientHeight || 0;
    var isTouch =
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
    var sw = Math.min(window.screen && window.screen.width ? window.screen.width : 0, window.screen && window.screen.height ? window.screen.height : 0);

    // Detect phone browser forced into ~980px "Request Desktop Site" portrait viewport
    var isPhoneDesktopSite =
      isTouch &&
      vw >= 700 &&
      vw < 1024 &&
      (vh > vw * 1.35 || (sw >= 320 && sw <= 480));

    if (isPhoneDesktopSite) {
      var physicalPhoneW = sw >= 320 && sw <= 480 ? sw : 412;
      var scale = Math.max(1.5, Math.min(vw / physicalPhoneW, 2.45));
      var targetRootPx = Math.round(16.5 * scale * 100) / 100;
      html.classList.add('ios-phone-desktop-mode');
      html.style.setProperty('--ios-vp-scale', scale.toFixed(3));
      html.style.fontSize = targetRootPx + 'px';
      if (Math.abs(targetRootPx - lastAppliedRootPx) >= 0.5) {
        lastAppliedRootPx = targetRootPx;
        requestAnimationFrame(syncVirtualListRowMetrics);
      }
      mountDesktopModeHint(true);
    } else {
      var wasDesktopSite = html.classList.contains('ios-phone-desktop-mode');
      html.classList.remove('ios-phone-desktop-mode');
      html.style.removeProperty('--ios-vp-scale');
      html.style.removeProperty('font-size');
      if (wasDesktopSite || lastAppliedRootPx !== 0) {
        lastAppliedRootPx = 0;
        requestAnimationFrame(syncVirtualListRowMetrics);
      }
      mountDesktopModeHint(false);
    }
  }

  /* ========================================================================
     1. Zero-Double-Slide & Zero-Double-Back Mobile Navigation Engine
     Big-Tech Standard (Gmail Mobile Web / Chrome Android Predictive Back):
     (a) Never fight Android Chrome / iOS Safari's native edge-swipe Back
         animation with a second SPA CSS slide-out (pane-push-out / pane-pop-in)!
         Override GoferMobileNav.animatePaneClose on <1024px to clear the
         reader synchronously in 0ms (1 frame) -> ZERO "两页划过"!
     (b) Prevent iframe.src from pushing phantom history entries by detaching
         before setting src and re-inserting the same iframe node.
     (c) Track the mail list's Navigation API entry key (Chrome Android 102+)
         so tapping "←" atomically traverses straight to the list entry in
         1 single step (fallback: debounced history.back() + safety net).
     (d) Ensure mailListPopState always matches "/" and "/folder/<id>" so
         navigation.js never fires a redundant full-page reload.
     ======================================================================== */
  var mobileCloseGuardUntil = 0;
  var savedListNavKey = null;

  function isMobileViewport() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 1023.98px)').matches);
  }

  function recordListNavKeyIfOnList() {
    if (!window.navigation || !window.navigation.currentEntry) return;
    var mv = document.getElementById('mail-view');
    var hasOpenMail = !!(mv && mv.querySelector('.mail-view-frame'));
    if (!hasOpenMail && !/^\/folder\/[^/]+\/[^/]+$/.test(window.location.pathname)) {
      savedListNavKey = window.navigation.currentEntry.key || null;
    }
  }

  function watchNavigationEntries() {
    if (window.__iosNavKeyWatched || !window.navigation || typeof window.navigation.addEventListener !== 'function') return;
    window.__iosNavKeyWatched = true;
    window.navigation.addEventListener('currententrychange', function () {
      setTimeout(recordListNavKeyIfOnList, 0);
    });
  }

  function patchMobileBackNavigation() {
    watchNavigationEntries();
    recordListNavKeyIfOnList();

    // (a) Kill sluggish full-page/pane slide animations on BOTH Desktop & Mobile:
    // - Eliminates Gofer's 280ms HTMX swap stall (appPanelsSlideRemaining)
    // - Eliminates full-viewport panel slide & layout measurement reflows
    // - Makes Mail <-> Contacts <-> Calendar <-> Settings & Reader Back instant!
    if (typeof window.appPanelsSlideRemaining === 'function' && !window.appPanelsSlideRemaining.__iosFast) {
      var fastZero = function () { return 0; };
      fastZero.__iosFast = true;
      window.appPanelsSlideRemaining = fastZero;
    }
    if (typeof window.slideAppPanels === 'function' && !window.slideAppPanels.__iosFast) {
      var fastNoopSlide = function () {};
      fastNoopSlide.__iosFast = true;
      window.slideAppPanels = fastNoopSlide;
    }
    if (typeof window.measureAppPanels === 'function' && !window.measureAppPanels.__iosFast) {
      var fastNullMeasure = function () { return null; };
      fastNullMeasure.__iosFast = true;
      window.measureAppPanels = fastNullMeasure;
    }

    if (window.GoferMobileNav && !window.GoferMobileNav.__iosInstantPanePatched) {
      window.GoferMobileNav.animatePaneClose = function (clear) {
        document.documentElement.removeAttribute('data-pane-anim');
        if (typeof clear === 'function') clear();
        document.documentElement.removeAttribute('data-pane-anim');
        syncBodyClasses();
      };

      window.GoferMobileNav.animatePaneOpen = function () {
        document.documentElement.removeAttribute('data-pane-anim');
      };

      window.GoferMobileNav.__iosInstantPanePatched = true;
    }

    // (b) Zero-history-push email body iframe loader
    if (typeof window.setEmailBodyFrameSrc === 'function' && !window.setEmailBodyFrameSrc.__iosNoHistoryPatched) {
      var origSetBody = window.setEmailBodyFrameSrc;
      var wrappedSetBody = function (iframe, url, forceReload) {
        if (!iframe || !iframe.isConnected) return false;
        var address;
        try {
          address = new URL(url, window.location.origin);
        } catch (e) {
          return origSetBody.call(this, iframe, url, forceReload);
        }
        address.searchParams.delete('body_request');
        var absolute = address.toString();
        if (!forceReload && iframe.dataset.bodySrc === absolute) return false;

        if (iframe._bodyAttempt && typeof window.stopEmailBodyWatchdog === 'function') {
          window.stopEmailBodyWatchdog(iframe._bodyAttempt);
        }
        window.emailBodyRequestID = (Number(window.emailBodyRequestID) || 0) + 1;
        var attempt = { id: String(window.emailBodyRequestID), timer: null, loaded: false };
        iframe._bodyAttempt = attempt;
        iframe._bodyReported = false;
        iframe._bodyMeasuredWidth = undefined;
        iframe.dataset.bodySrc = absolute;
        iframe.dataset.bodyScrollViewport = String(address.searchParams.get('text') === 'large');
        iframe.hidden = false;
        iframe.classList.remove('opacity-0');
        if (typeof window.clearEmailBodyError === 'function') {
          window.clearEmailBodyError(iframe.dataset.emailId);
        }
        var loader = document.querySelector('[data-email-body-loading="' + iframe.dataset.emailId + '"]');
        if (loader) loader.classList.remove('hidden');

        address.searchParams.set('body_request', attempt.id);
        var requestURL = address.toString();

        var parent = iframe.parentNode;
        var next = iframe.nextSibling;
        if (parent) {
          parent.removeChild(iframe);
          iframe.setAttribute('src', requestURL);
          parent.insertBefore(iframe, next);
        } else {
          iframe.setAttribute('src', requestURL);
        }

        if (typeof window.startEmailBodyWatchdog === 'function') {
          window.startEmailBodyWatchdog(iframe);
        }
        return true;
      };
      wrappedSetBody.__iosNoHistoryPatched = true;
      window.setEmailBodyFrameSrc = wrappedSetBody;
    }

    // (c) Resilient mailListPopState fallback (prevents navigation.js full reload)
    if (typeof window.mailListPopState === 'function' && !window.mailListPopState.__iosPopPatched) {
      var origPopState = window.mailListPopState;
      var wrappedPopState = function (href) {
        var res = origPopState.call(this, href);
        if (res) return res;
        var container = document.getElementById('mail-list-scroll');
        var vml = container && container.isConnected && container._virtualMailList;
        if (!vml || vml.searchScope) return null;
        try {
          var url = new URL(href, window.location.href);
          if (url.origin !== window.location.origin) return null;
          var folderId = vml.folderID || 'inbox';
          var isFolderRoot =
            (url.pathname === '/' && folderId === 'inbox') ||
            url.pathname === '/folder/' + folderId ||
            url.pathname === '/folder/' + encodeURIComponent(folderId);
          if (!isFolderRoot) return null;
          var expectedFilter = typeof vml.filterQueryString === 'function' ? vml.filterQueryString() : '';
          if (url.search.replace(/^\?/, '') !== expectedFilter) return null;
          vml.listAddress = url.pathname + url.search;
          return { folder: folderId, email: null };
        } catch (e) {
          return null;
        }
      };
      wrappedPopState.__iosPopPatched = true;
      window.mailListPopState = wrappedPopState;
    }

    // (d) Atomic 1-step closeMobileMailView using Navigation API or history.back()
    if (typeof window.closeMobileMailView === 'function' && !window.closeMobileMailView.__iosClosePatched) {
      var origClose = window.closeMobileMailView;
      var wrappedClose = function () {
        var now = Date.now();
        if (now < mobileCloseGuardUntil) return;
        mobileCloseGuardUntil = now + 260;
        closeReaderOverflowMenu();
        if (isMobileViewport()) {
          document.documentElement.removeAttribute('data-pane-anim');
        }

        // Prefer W3C Navigation API traverseTo(listEntry) when available on Chrome Android
        if (savedListNavKey && window.navigation && typeof window.navigation.entries === 'function') {
          var entries = window.navigation.entries();
          var curIdx = window.navigation.currentEntry ? window.navigation.currentEntry.index : -1;
          for (var i = entries.length - 1; i >= 0; i--) {
            if (entries[i].key === savedListNavKey && i < curIdx) {
              try {
                window.navigation.traverseTo(savedListNavKey);
                return;
              } catch (e) {}
              break;
            }
          }
        }

        if (history.state && history.state.email && history.state.fromList) {
          var beforeHref = window.location.href;
          history.back();
          setTimeout(function () {
            var mv = document.getElementById('mail-view');
            if (window.location.href === beforeHref && mv && mv.querySelector('.mail-view-frame')) {
              var container = document.getElementById('mail-list-scroll');
              var vml = container && container._virtualMailList;
              if (vml) {
                var emailId = vml.selectedEmailId;
                vml.selectedEmailId = null;
                if (typeof vml.syncSelectionClasses === 'function') vml.syncSelectionClasses(vml.itemsContainer);
                if (typeof vml.replaceUrl === 'function') vml.replaceUrl();
                document.dispatchEvent(new CustomEvent('gofer:mail-view-closed', { detail: { emailId: emailId } }));
              }
              if (typeof window.setMailViewEmpty === 'function') window.setMailViewEmpty();
            }
          }, 180);
          return;
        }
        return origClose.apply(this, arguments);
      };
      wrappedClose.__iosClosePatched = true;
      window.closeMobileMailView = wrappedClose;
    }
  }

  /* ========================================================================
     1b. Mobile Gesture Engine:
         - Completely disables Gofer's "Right-Swipe to Archive"
         - Turns Right-Swipe on the mail list into smooth Sidebar Drawer open
           (with real-time finger-follow preview!)
         - Adds Left-Swipe on open Sidebar Drawer / backdrop to close it
         - Keeps Gofer's Left-Swipe to Delete & Long-Press Selection intact
     ======================================================================== */
  function setupMobileDrawerSwipeGesture() {
    if (window.__iosDrawerSwipeReady) return;
    window.__iosDrawerSwipeReady = true;

    var swipe = null;
    var ignoringSyntheticCancel = false;
    var suppressClickUntil = 0;
    var dragRafId = 0;
    var pendingDragMx = 0;

    function isDrawerOpen() {
      return document.documentElement.hasAttribute('data-mobile-nav-open');
    }

    function clearInlineDrawerDrag(drawer, backdrop) {
      if (dragRafId) {
        cancelAnimationFrame(dragRafId);
        dragRafId = 0;
      }
      if (drawer) {
        drawer.style.transition = '';
        drawer.style.transform = '';
        drawer.style.visibility = '';
        drawer.style.willChange = '';
      }
      if (backdrop) {
        backdrop.style.transition = '';
        backdrop.style.opacity = '';
        backdrop.style.visibility = '';
        backdrop.style.pointerEvents = '';
        backdrop.style.willChange = '';
      }
    }

    function flushDrawerDragFrame() {
      dragRafId = 0;
      if (!swipe || !swipe.locked || !swipe.drawer) return;
      var drawer = swipe.drawer;
      var backdrop = swipe.backdrop;
      var w = swipe.drawerW;
      var mx = pendingDragMx;
      if (swipe.kind === 'open') {
        var clamped = Math.max(0, Math.min(mx, w));
        drawer.style.transform = 'translate3d(' + (clamped - w) + 'px, 0, 0)';
        if (backdrop) {
          backdrop.style.opacity = (clamped / w).toFixed(3);
        }
      } else if (swipe.kind === 'close') {
        var clampedClose = Math.min(0, Math.max(mx, -w));
        drawer.style.transform = 'translate3d(' + clampedClose + 'px, 0, 0)';
        if (backdrop) {
          backdrop.style.opacity = Math.max(0, 1 + clampedClose / w).toFixed(3);
        }
      }
    }

    function abortGoferRowGestures(target) {
      if (!target) return;
      ignoringSyntheticCancel = true;
      try {
        target.dispatchEvent(new Event('touchcancel', { bubbles: true, cancelable: false }));
      } catch (e) {}
      ignoringSyntheticCancel = false;
      var swipingRows = document.querySelectorAll('#mail-list-scroll .mail-list-item[data-swiping]');
      for (var i = 0; i < swipingRows.length; i++) {
        swipingRows[i].removeAttribute('data-swiping');
        swipingRows[i].removeAttribute('data-swipe-armed');
        var a = swipingRows[i].querySelector(':scope > a');
        if (a) {
          a.style.transition = '';
          a.style.transform = '';
        }
        var strip = swipingRows[i].querySelector(':scope > .mail-swipe-action');
        if (strip) strip.remove();
      }
    }

    window.addEventListener(
      'click',
      function (ev) {
        if (Date.now() < suppressClickUntil) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          ev.stopPropagation();
        }
      },
      true
    );

    window.addEventListener(
      'touchstart',
      function (ev) {
        swipe = null;
        if (!isPracticalActive()) return;
        if (!isMobileViewport() || !ev.touches || ev.touches.length !== 1) return;
        if (document.body && document.body.classList.contains('ios-reading-mail')) return;
        var tgt = ev.target;
        if (!tgt || !tgt.closest) return;
        // Ignore modals, dialogs, popovers, inputs
        if (tgt.closest('[data-slot="dialog-content"], [role="dialog"], [role="menu"], input, textarea, select')) return;

        var t = ev.touches[0];
        var openNow = isDrawerOpen();

        if (openNow) {
          swipe = {
            kind: 'close',
            x: t.clientX,
            y: t.clientY,
            lastX: t.clientX,
            t0: Date.now(),
            locked: false,
            target: tgt
          };
          return;
        }

        // Only attach right-swipe drawer opener on main workspace/list area (not while selecting)
        var mailList = document.getElementById('mail-list');
        if (mailList && mailList.hasAttribute('data-mail-selecting')) return;
        if (!tgt.closest('#main-content, #mail-list, #contacts-list-scroll, #calendar-main, header.mobile-topbar')) return;

        swipe = {
          kind: 'open',
          x: t.clientX,
          y: t.clientY,
          lastX: t.clientX,
          t0: Date.now(),
          locked: false,
          target: tgt
        };
      },
      { capture: true, passive: true }
    );

    window.addEventListener(
      'touchmove',
      function (ev) {
        if (!swipe || !ev.touches || ev.touches.length !== 1) return;
        var t = ev.touches[0];
        var mx = t.clientX - swipe.x;
        var my = t.clientY - swipe.y;
        swipe.lastX = t.clientX;

        if (!swipe.locked) {
          if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
          if (Math.abs(my) >= Math.abs(mx) * 0.9) {
            // Vertical scroll -> hands off completely
            swipe = null;
            return;
          }
          if (swipe.kind === 'open') {
            if (mx < 0) {
              // Left-swipe -> hand off to Gofer's native left-swipe delete
              swipe = null;
              return;
            }
            // Right-swipe locked -> hijack from Gofer archive & open sidebar!
            swipe.locked = true;
            abortGoferRowGestures(swipe.target);
            swipe.drawer = document.querySelector('aside.app-drawer');
            swipe.backdrop = document.querySelector('.mobile-nav-backdrop');
            swipe.drawerW = (swipe.drawer && swipe.drawer.offsetWidth) || Math.min(window.innerWidth * 0.82, 328);
            if (swipe.drawer) {
              swipe.drawer.style.transition = 'none';
              swipe.drawer.style.visibility = 'visible';
              swipe.drawer.style.willChange = 'transform';
            }
            if (swipe.backdrop) {
              swipe.backdrop.style.transition = 'none';
              swipe.backdrop.style.visibility = 'visible';
              swipe.backdrop.style.willChange = 'opacity';
            }
          } else if (swipe.kind === 'close') {
            if (mx > 0) {
              swipe = null;
              return;
            }
            swipe.locked = true;
            swipe.drawer = document.querySelector('aside.app-drawer');
            swipe.backdrop = document.querySelector('.mobile-nav-backdrop');
            swipe.drawerW = (swipe.drawer && swipe.drawer.offsetWidth) || Math.min(window.innerWidth * 0.82, 328);
            if (swipe.drawer) {
              swipe.drawer.style.transition = 'none';
              swipe.drawer.style.visibility = 'visible';
              swipe.drawer.style.willChange = 'transform';
            }
            if (swipe.backdrop) {
              swipe.backdrop.style.transition = 'none';
              swipe.backdrop.style.willChange = 'opacity';
            }
          }
        }

        if (swipe.locked) {
          ev.stopImmediatePropagation();
          ev.stopPropagation();
          pendingDragMx = mx;
          if (!dragRafId) {
            dragRafId = requestAnimationFrame(flushDrawerDragFrame);
          }
        }
      },
      { capture: true, passive: true }
    );

    function finishSwipe(ev, cancelled) {
      if (ignoringSyntheticCancel) return;
      if (!swipe) return;
      var s = swipe;
      swipe = null;
      if (!s.locked) return;

      ev.stopImmediatePropagation();
      ev.stopPropagation();

      var drawer = document.querySelector('aside.app-drawer');
      var backdrop = document.querySelector('.mobile-nav-backdrop');
      clearInlineDrawerDrag(drawer, backdrop);
      suppressClickUntil = Date.now() + 320;

      if (cancelled) return;

      var dx = s.lastX - s.x;
      var dt = Math.max(1, Date.now() - s.t0);
      var vx = Math.abs(dx) / dt;

      if (s.kind === 'open') {
        if (dx >= 52 || (vx > 0.35 && dx >= 24)) {
          if (window.GoferMobileNav && typeof window.GoferMobileNav.open === 'function') {
            window.GoferMobileNav.open();
          } else {
            document.documentElement.setAttribute('data-mobile-nav-open', '');
          }
        }
      } else if (s.kind === 'close') {
        if (dx <= -48 || (vx > 0.35 && dx <= -24)) {
          if (window.GoferMobileNav && typeof window.GoferMobileNav.close === 'function') {
            window.GoferMobileNav.close();
          } else {
            document.documentElement.removeAttribute('data-mobile-nav-open');
          }
        }
      }
    }

    window.addEventListener('touchend', function (ev) { finishSwipe(ev, false); }, { capture: true, passive: true });
    window.addEventListener('touchcancel', function (ev) { finishSwipe(ev, true); }, { capture: true, passive: true });
  }

  /* ========================================================================
     2. Receiving Mailbox Pill on Line 1 Immediately After Sender Name
        e.g. "Google  [● Gmail tsangym98]                      16:32"
        Lets multi-account users tell at a glance WHICH of their mailboxes
        received each email without opening it.
     ======================================================================== */
  function extractCardReceivingAccount(card) {
    var accWrap = card.querySelector('[data-mail-card-field="account"]');
    if (accWrap) {
      var marker = accWrap.querySelector('.account-color-marker');
      var markerStyle = marker ? (marker.getAttribute('style') || '') : '';
      var labelEl = accWrap.querySelector('.truncate') || accWrap.querySelector('.mail-list-card-account') || accWrap;
      var label = labelEl ? (labelEl.textContent || '').trim() : '';
      if (label) {
        return { label: label, markerStyle: markerStyle };
      }
    }
    // Fallback for single-account folders where Gofer omits [data-mail-card-field="account"]
    var toEl = card.querySelector('[data-mail-card-field="to"]');
    if (toEl) {
      var rawTo = (toEl.textContent || '').trim();
      rawTo = rawTo.replace(/^(收件人|发给|To)\s*[:：]?\s*/i, '').trim();
      if (rawTo) {
        var m = rawTo.match(/<([^>]+)>/);
        var cleanTo = m ? m[1].trim() : rawTo;
        if (cleanTo) return { label: cleanTo, markerStyle: '' };
      }
    }
    return null;
  }

  function enhanceMailCardElement(card) {
    if (!isPracticalActive()) return;
    if (!card || card.nodeType !== 1) return;
    var fromEl = card.querySelector('[data-mail-card-field="from"]');
    if (!fromEl || fromEl.getAttribute('data-ios-account-enhanced') === '1') return;
    fromEl.setAttribute('data-ios-account-enhanced', '1');

    var info = extractCardReceivingAccount(card);
    if (!info || !info.label) return;

    var nameSpan = document.createElement('span');
    nameSpan.className = 'ios-from-name';
    while (fromEl.firstChild) {
      nameSpan.appendChild(fromEl.firstChild);
    }

    var pill = document.createElement('span');
    pill.className = 'ios-from-account';
    pill.title = '收件邮箱：' + info.label;
    pill.setAttribute('aria-label', '收件邮箱 ' + info.label);

    if (info.markerStyle) {
      var dot = document.createElement('span');
      dot.className = 'ios-from-account-dot account-color-marker';
      dot.setAttribute('style', info.markerStyle);
      pill.appendChild(dot);
    }

    var lbl = document.createElement('span');
    lbl.className = 'ios-from-account-label';
    lbl.textContent = info.label;
    pill.appendChild(lbl);

    fromEl.classList.add('ios-from-with-account');
    fromEl.appendChild(nameSpan);
    fromEl.appendChild(pill);
  }

  function restoreMailCardsIn(root) {
    if (!root || !root.querySelectorAll) return;
    var enhanced = root.querySelectorAll('[data-mail-card-field="from"][data-ios-account-enhanced="1"]');
    for (var i = 0; i < enhanced.length; i++) {
      var fromEl = enhanced[i];
      var nameSpan = fromEl.querySelector(':scope > .ios-from-name');
      var pill = fromEl.querySelector(':scope > .ios-from-account');
      if (pill) pill.remove();
      if (nameSpan) {
        while (nameSpan.firstChild) {
          fromEl.insertBefore(nameSpan.firstChild, nameSpan);
        }
        nameSpan.remove();
      }
      fromEl.classList.remove('ios-from-with-account');
      fromEl.removeAttribute('data-ios-account-enhanced');
    }
  }

  function enhanceMailCardsIn(root) {
    if (!root || !root.querySelectorAll) return;
    if (!isPracticalActive()) {
      restoreMailCardsIn(root);
      return;
    }
    if (root.classList && root.classList.contains('mail-list-card')) {
      enhanceMailCardElement(root);
      return;
    }
    var cards = root.querySelectorAll('.mail-list-card');
    for (var i = 0; i < cards.length; i++) {
      enhanceMailCardElement(cards[i]);
    }
  }

  // Hook Gofer's applyMailCardLayoutSettings so desktop card layout init/re-apply
  // ALWAYS places the receiving mailbox pill immediately after the sender name!
  function hookCardLayoutSettings() {
    if (typeof window.applyMailCardLayoutSettings === 'function' && !window.applyMailCardLayoutSettings.__iosAccountHooked) {
      var origApplyLayout = window.applyMailCardLayoutSettings;
      var wrappedApplyLayout = function (root) {
        var res = origApplyLayout.apply(this, arguments);
        enhanceMailCardsIn(root || document.getElementById('mail-list-scroll') || document);
        return res;
      };
      wrappedApplyLayout.__iosAccountHooked = true;
      window.applyMailCardLayoutSettings = wrappedApplyLayout;
    }
  }

  // Apply BEFORE DOMContentLoaded so VirtualMailList measures the right root rem on first frame!
  applyDynamicViewportScale();
  patchMobileBackNavigation();
  hookCardLayoutSettings();
  setupMobileDrawerSwipeGesture();

  function loadExpandedMap() {
    try {
      var raw = localStorage.getItem(EXPANDED_STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveExpandedMap(map) {
    try {
      localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function ensureMeta(name, content) {
    var el = document.querySelector('meta[name="' + name + '"]');
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute('name', name);
      document.head.appendChild(el);
    }
    el.setAttribute('content', content);
  }

  function syncBodyClasses() {
    if (!document.body) return;
    document.body.classList.toggle('ios-login-page', !!document.querySelector('[data-login-form]'));
    document.body.classList.toggle('ios-has-shell', !!document.getElementById('app-shell'));
    var mailView = document.getElementById('mail-view');
    var hasMailOpen = !!(mailView && mailView.querySelector('.mail-view-frame'));
    document.body.classList.toggle('ios-reading-mail', hasMailOpen);
  }

  function tagSplitButtons() {
    if (!isPracticalActive()) return;
    var leftBtns = document.querySelectorAll('.btn-skeuo.rounded-r-none');
    for (var i = 0; i < leftBtns.length; i++) {
      var parent = leftBtns[i].parentElement;
      if (parent && !parent.classList.contains('ios-split-btn')) {
        parent.classList.add('ios-split-btn');
      }
    }
  }

  function sunSvg() {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  }
  function moonSvg() {
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  }

  function syncThemeColor() {
    var isDark = document.documentElement.classList.contains('dark');
    if (isPracticalActive()) {
      ensureMeta('theme-color', isDark ? '#000000' : '#f2f2f7');
    }
    ensureMeta('mobile-web-app-capable', 'yes');
    ensureMeta('apple-mobile-web-app-capable', 'yes');
    ensureMeta('apple-mobile-web-app-status-bar-style', isDark ? 'black-translucent' : 'default');
    ensureMeta('apple-mobile-web-app-title', 'Gofer Mail');
    var vp = document.querySelector('meta[name="viewport"]');
    if (vp && vp.content.indexOf('viewport-fit=cover') === -1) {
      vp.content = vp.content + ', viewport-fit=cover';
    }
    var btn = document.getElementById('ios-theme-toggle-btn');
    if (btn) {
      btn.innerHTML = isDark ? sunSvg() + '<span>浅色</span>' : moonSvg() + '<span>深色</span>';
      btn.setAttribute('aria-label', isDark ? '切换浅色外观' : '切换深色外观');
    }
    var practicalPrev = document.querySelector('[data-theme-preview][data-theme="practical"]');
    if (practicalPrev) {
      practicalPrev.classList.toggle('dark', isDark);
    }
  }

  function toggleDarkMode() {
    var html = document.documentElement;
    var nextDark = !html.classList.contains('dark');
    if (typeof window.GoferSettings !== 'undefined' && typeof window.GoferSettings.set === 'function') {
      window.GoferSettings.set('theme', nextDark ? 'dark' : 'light');
    } else {
      html.classList.toggle('dark', nextDark);
    }
    syncThemeColor();
  }

  function applySavedMode() {
    syncThemeColor();
  }

  function getActiveTab() {
    var p = location.pathname || '/';
    if (p.indexOf('/contacts') === 0) return 'contacts';
    if (p.indexOf('/calendar') === 0) return 'calendar';
    if (p.indexOf('/settings') === 0) return 'settings';
    return 'mail';
  }

  function mountMobileTabBar() {
    if (!isPracticalActive()) return;
    if (!document.getElementById('app-shell')) return;
    var existing = document.getElementById('ios-mobile-tabbar');
    var active = getActiveTab();
    if (!existing) {
      var nav = document.createElement('nav');
      nav.id = 'ios-mobile-tabbar';
      nav.className = 'ios-mobile-tabbar';
      nav.setAttribute('aria-label', '主导航');
      nav.innerHTML =
        '<a href="/" data-ios-tab="mail">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2.5"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>' +
          '<span>邮件</span>' +
        '</a>' +
        '<a href="/contacts" data-ios-tab="contacts">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>' +
          '<span>联系人</span>' +
        '</a>' +
        '<a href="/calendar" data-ios-tab="calendar">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2.5"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>' +
          '<span>日历</span>' +
        '</a>' +
        '<a href="/settings/accounts" data-ios-tab="settings">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>' +
          '<span>设置</span>' +
        '</a>';
      document.body.appendChild(nav);
      existing = nav;
    }
    var links = existing.querySelectorAll('a[data-ios-tab]');
    for (var i = 0; i < links.length; i++) {
      links[i].classList.toggle('ios-tab-active', links[i].getAttribute('data-ios-tab') === active);
    }
  }

  function checkCheckSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg>';
  }

  function getCurrentMailFolderId() {
    var scrollEl = document.getElementById('mail-list-scroll');
    if (scrollEl) {
      var fid = scrollEl.getAttribute('data-folder-id');
      if (fid) return fid;
    }
    var m = (location.pathname || '').match(/^\/folder\/([^/?#]+)/);
    if (m && m[1]) {
      try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
    }
    return 'inbox';
  }

  function isFolderMarkable(folderID) {
    if (!folderID) return false;
    var low = String(folderID).toLowerCase();
    if (low === 'starred' || low === 'scheduled' || /^starred(-|$)/.test(low)) return false;
    return true;
  }

  var markAllReadBusy = false;

  function triggerMarkAllRead(triggerBtn) {
    if (markAllReadBusy) return;
    var folderID = getCurrentMailFolderId();
    if (!isFolderMarkable(folderID)) return;

    markAllReadBusy = true;
    var allBtns = document.querySelectorAll('.ios-mark-all-read-btn, .ios-mobile-mark-read-btn');
    for (var i = 0; i < allBtns.length; i++) {
      allBtns[i].disabled = true;
      allBtns[i].classList.remove('is-done');
      var sp = allBtns[i].querySelector('span');
      if (sp) sp.textContent = '标记中...';
    }

    fetch('/api/folders/' + encodeURIComponent(folderID) + '/mark-read', {
      method: 'POST',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      })
      .then(function (data) {
        var marked = data && typeof data.marked === 'number' ? data.marked : 0;

        // 1. Optimistically clear unread styling in currently mounted rows
        var unreadItems = document.querySelectorAll('#mail-list-scroll .mail-list-item[data-is-read="false"]');
        for (var j = 0; j < unreadItems.length; j++) {
          unreadItems[j].setAttribute('data-is-read', 'true');
        }

        // 2. Refresh VirtualMailList & sidebar unread badges
        var scrollEl = document.getElementById('mail-list-scroll');
        var vml = scrollEl && scrollEl._virtualMailList;
        if (vml && typeof vml.refreshCurrentFolder === 'function') {
          vml.refreshCurrentFolder({ noAnimation: true }).catch(function () {});
        }
        if (typeof window.refreshSidebarUnread === 'function') {
          try { window.refreshSidebarUnread(); } catch (e) {}
        } else {
          fetch('/api/folders/unread', { headers: { 'HX-Request': 'true' }, credentials: 'same-origin' })
            .then(function (r) { return r.ok ? r.text() : ''; })
            .then(function (html) {
              if (!html) return;
              var tmp = document.createElement('div');
              tmp.innerHTML = html;
              var oob = tmp.querySelectorAll('[id]');
              for (var k = 0; k < oob.length; k++) {
                var target = document.getElementById(oob[k].id);
                if (target && target.parentNode) {
                  target.outerHTML = oob[k].outerHTML;
                }
              }
              enhanceSidebarAccounts();
            })
            .catch(function () {});
        }

        // 3. Feedback on button + Gofer native toast if available
        var doneText = marked > 0 ? '已全部已读 (' + marked + ')' : '暂无未读';
        for (var b = 0; b < allBtns.length; b++) {
          allBtns[b].classList.add('is-done');
          var label = allBtns[b].querySelector('span');
          if (label) label.textContent = doneText;
        }
        if (typeof window.showGoferToast === 'function') {
          window.showGoferToast({
            id: 'ios-mark-all-read',
            title: marked > 0 ? '已将当前文件夹全部标为已读' : '当前文件夹没有未读邮件',
            description: marked > 0 ? '共标记 ' + marked + ' 封邮件为已读，已同步至服务器' : '',
            variant: marked > 0 ? 'success' : 'info',
            icon: marked > 0 ? 'check' : 'info',
            position: 'bottom-right',
            duration: 3200,
            dismissible: true
          });
        }
        setTimeout(function () {
          var curBtns = document.querySelectorAll('.ios-mark-all-read-btn, .ios-mobile-mark-read-btn');
          for (var c = 0; c < curBtns.length; c++) {
            curBtns[c].classList.remove('is-done');
            var s = curBtns[c].querySelector('span');
            if (s) s.textContent = '全部已读';
          }
          syncActiveAccountHighlight();
        }, 2400);
      })
      .catch(function (err) {
        console.warn('mark-all-read failed:', err);
        for (var b = 0; b < allBtns.length; b++) {
          var s = allBtns[b].querySelector('span');
          if (s) s.textContent = '标记失败';
        }
        setTimeout(function () {
          var curBtns = document.querySelectorAll('.ios-mark-all-read-btn, .ios-mobile-mark-read-btn');
          for (var c = 0; c < curBtns.length; c++) {
            var s = curBtns[c].querySelector('span');
            if (s) s.textContent = '全部已读';
          }
        }, 2200);
      })
      .finally(function () {
        markAllReadBusy = false;
        var curBtns = document.querySelectorAll('.ios-mark-all-read-btn, .ios-mobile-mark-read-btn');
        for (var c = 0; c < curBtns.length; c++) {
          curBtns[c].disabled = false;
        }
      });
  }

  function mountMarkAllReadButton() {
    if (!isPracticalActive()) return;
    var folderID = getCurrentMailFolderId();
    var markable = isFolderMarkable(folderID);

    // 1. Desktop Mail List Header (.mail-list-title-row right slot)
    var titleRow = document.querySelector('#mail-list .mail-list-title-row');
    if (titleRow) {
      var btn = document.getElementById('ios-mark-all-read-btn');
      if (!btn) {
        btn = document.createElement('button');
        btn.id = 'ios-mark-all-read-btn';
        btn.type = 'button';
        btn.className = 'ios-mark-all-read-btn';
        btn.title = '一键将当前文件夹所有未读邮件标记为已读';
        btn.innerHTML = checkCheckSvg() + '<span>全部已读</span>';
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          triggerMarkAllRead(btn);
        });
        titleRow.appendChild(btn);
      }
      btn.style.display = markable ? 'inline-flex' : 'none';
    }

    // 2. Mobile Topbar right action area (only on Mail views)
    var mobileHeader = document.querySelector('header.mobile-topbar');
    if (mobileHeader) {
      var mBtn = document.getElementById('ios-mobile-mark-read-btn');
      var isMailPage = !!document.getElementById('mail-list-scroll');
      if (!isMailPage || !markable) {
        if (mBtn) mBtn.style.display = 'none';
      } else {
        if (!mBtn) {
          mBtn = document.createElement('button');
          mBtn.id = 'ios-mobile-mark-read-btn';
          mBtn.type = 'button';
          mBtn.className = 'ios-mobile-mark-read-btn mobile-topbar-button';
          mBtn.setAttribute('aria-label', '一键全部已读');
          mBtn.title = '一键全部已读';
          mBtn.innerHTML = checkCheckSvg();
          mBtn.addEventListener('click', function (ev) {
            ev.preventDefault();
            ev.stopPropagation();
            triggerMarkAllRead(mBtn);
          });
          var actionsHost =
            mobileHeader.querySelector('.mobile-topbar-mail-actions') ||
            mobileHeader.querySelector('[data-mobile-topbar-actions]') ||
            mobileHeader.querySelector('.flex.items-center:last-child') ||
            mobileHeader;
          actionsHost.insertBefore(mBtn, actionsHost.firstChild);
        }
        mBtn.style.display = 'inline-flex';
      }
    }
  }

  /* ========================================================================
     Full-Height Immersive Mobile Email Reader (Apple Mail / Gmail iOS)
     - Consolidates Reply + Translate + Remote Images + Delete + Archive + "⋯"
       into ONE slim 48px sticky top bar
     - Moves Reply All, Forward, Day/Night Body Mode, Unread, Star, Move,
       Labels, Spam cleanly into an Apple frosted overflow dropdown
     - Zero duplicated DOM logic: every item proxies Gofer's native buttons!
     ======================================================================== */
  function replyIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>';
  }
  function replyAllIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 17 2 12 7 7"/><polyline points="12 17 7 12 12 7"/><path d="M22 18v-2a4 4 0 0 0-4-4H7"/></svg>';
  }
  function forwardIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/></svg>';
  }
  function moreIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/><circle cx="5" cy="12" r="1.2"/></svg>';
  }
  function contrastIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor" opacity="0.22"/></svg>';
  }

  function closeReaderOverflowMenu() {
    var menu = document.getElementById('ios-reader-overflow-menu');
    if (menu) menu.classList.remove('is-open');
  }

  document.addEventListener('click', function (ev) {
    var menu = document.getElementById('ios-reader-overflow-menu');
    if (!menu || !menu.classList.contains('is-open')) return;
    if (ev.target && ev.target.closest && (ev.target.closest('#ios-reader-overflow-menu') || ev.target.closest('#ios-reader-more-btn'))) {
      return;
    }
    closeReaderOverflowMenu();
  });

  function findReplyBarButton(kind) {
    var bar = document.getElementById('reply-bar');
    if (!bar) return null;
    var btns = bar.querySelectorAll('button[data-on-click]');
    for (var i = 0; i < btns.length; i++) {
      var act = btns[i].getAttribute('data-on-click') || '';
      if (act.indexOf('"' + kind + '"') !== -1) return btns[i];
    }
    if (kind === 'reply') return btns[0] || null;
    if (kind === 'reply-all') return btns[1] || null;
    if (kind === 'forward') return btns[2] || null;
    return null;
  }

  function enhanceMobileMailReader() {
    syncBodyClasses();
    if (!isPracticalActive()) {
      closeReaderOverflowMenu();
      return;
    }
    if (!window.matchMedia || !window.matchMedia('(max-width: 1023.98px)').matches) {
      closeReaderOverflowMenu();
      return;
    }
    var mailView = document.getElementById('mail-view');
    if (!mailView) return;
    var frame = mailView.querySelector('.mail-view-frame');
    if (!frame) {
      closeReaderOverflowMenu();
      return;
    }

    // Tap subject to expand/collapse if >2 lines
    var subj = frame.querySelector('.mail-view-subject-row h1[data-mail-field="subject"]');
    if (subj && !subj.__iosExpandBound) {
      subj.__iosExpandBound = true;
      subj.addEventListener('click', function () {
        subj.classList.toggle('ios-subject-expanded');
      });
    }

    var actions = frame.querySelector('.mail-view-toolbar .mail-view-actions');
    if (!actions || actions.getAttribute('data-ios-reader-enhanced') === '1') return;
    actions.setAttribute('data-ios-reader-enhanced', '1');

    // Collect Gofer's native toolbar buttons (after back button):
    // Order in Gofer mailview.templ: [0]=Back, [1]=Delete, [2]=Archive, [3]=Move, [4]=Spam, [5]=Star, [6]=Labels, [7]=Read/Unread
    var nativeBtns = [];
    var allBtns = actions.querySelectorAll('button');
    for (var i = 0; i < allBtns.length; i++) {
      var b = allBtns[i];
      if (b.classList.contains('mobile-back-button')) continue;
      nativeBtns.push(b);
    }

    // Fold Move/Spam/Star/Labels/Read (index >= 2) into the "⋯" dropdown menu
    var foldedNative = [];
    for (var j = 2; j < nativeBtns.length; j++) {
      var nb = nativeBtns[j];
      var host = nb.closest('.contents') || nb;
      nb.classList.add('ios-mobile-folded-action');
      if (host !== nb && host.parentElement === actions) {
        host.classList.add('ios-mobile-folded-action');
      }
      var lbl =
        (nb.querySelector('.mail-view-action-label:not([data-when-read="false"])') && nb.querySelector('.mail-view-action-label').textContent.trim()) ||
        nb.getAttribute('aria-label') ||
        '更多操作';
      var svgEl = nb.querySelector('svg');
      foldedNative.push({
        btn: nb,
        label: lbl,
        svgHtml: svgEl ? svgEl.outerHTML : ''
      });
    }

    // Reparent Gofer's native Translate & Remote-Image controls from body-tools into slim topbar (single-mail view only!)
    var isThreadView = Boolean(frame.querySelector('.mail-view-thread-frame'));
    var bodyTools = isThreadView ? null : frame.querySelector('.mail-view-body-tools');
    var cycleThemeBtn = null;
    if (bodyTools) {
      var remoteBanner = bodyTools.querySelector('[data-remote-content-banner]');
      var translateShell = bodyTools.querySelector('[data-translate-email-icon-shell]');
      cycleThemeBtn = bodyTools.querySelector('[data-email-body-mode-cycle]');
      var firstActionNode = nativeBtns[0] ? (nativeBtns[0].closest('span.contents') || nativeBtns[0]) : null;

      if (remoteBanner) {
        actions.insertBefore(remoteBanner, firstActionNode);
      }
      if (translateShell) {
        actions.insertBefore(translateShell, firstActionNode);
      }
      bodyTools.classList.add('ios-body-tools-folded');
    }

    // Add crisp Apple Blue "Reply" icon button right into the slim top bar!
    var replyTopBtn = document.createElement('button');
    replyTopBtn.type = 'button';
    replyTopBtn.className = 'ios-reader-mobile-btn ios-reader-reply-btn';
    replyTopBtn.setAttribute('aria-label', '回复');
    replyTopBtn.title = '回复';
    replyTopBtn.innerHTML = replyIconSvg();
    replyTopBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var chatInput = frame.querySelector('.mail-view-thread-frame.ios-chat-mode-active .ios-chat-composer-input');
      if (chatInput) {
        chatInput.focus();
        return;
      }
      var target = findReplyBarButton('reply');
      if (target) {
        target.click();
      } else if (typeof window.handleReply === 'function') {
        var anchor = frame.querySelector('[data-thread-reply-data]');
        window.handleReply(anchor, 'reply');
      }
    });
    var backBtn = actions.querySelector('.mobile-back-button');
    if (backBtn && backBtn.nextSibling) {
      actions.insertBefore(replyTopBtn, backBtn.nextSibling);
    } else {
      actions.appendChild(replyTopBtn);
    }

    // Add "⋯" Overflow Dropdown Trigger at far right of slim top bar
    var moreBtn = document.createElement('button');
    moreBtn.id = 'ios-reader-more-btn';
    moreBtn.type = 'button';
    moreBtn.className = 'ios-reader-mobile-btn';
    moreBtn.setAttribute('aria-label', '更多操作');
    moreBtn.title = '更多操作';
    moreBtn.innerHTML = moreIconSvg();
    actions.appendChild(moreBtn);

    // Build / refresh frosted Apple dropdown menu
    var oldMenu = document.getElementById('ios-reader-overflow-menu');
    if (oldMenu) oldMenu.remove();
    var menu = document.createElement('div');
    menu.id = 'ios-reader-overflow-menu';
    menu.className = 'ios-reader-overflow-menu';
    menu.setAttribute('role', 'menu');

    function addMenuItem(svgHtml, label, onClick) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'ios-reader-overflow-item';
      item.setAttribute('role', 'menuitem');
      item.innerHTML = (svgHtml || '') + '<span>' + label + '</span>';
      item.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        closeReaderOverflowMenu();
        onClick();
      });
      menu.appendChild(item);
    }
    function addSep() {
      var s = document.createElement('div');
      s.className = 'ios-reader-overflow-sep';
      menu.appendChild(s);
    }

    addMenuItem(replyAllIconSvg(), '全部回复', function () {
      var t = findReplyBarButton('reply-all');
      if (t) t.click();
      else if (typeof window.handleReply === 'function') window.handleReply(frame.querySelector('[data-thread-reply-data]'), 'reply-all');
    });
    addMenuItem(forwardIconSvg(), '转发邮件', function () {
      var t = findReplyBarButton('forward');
      if (t) t.click();
      else if (typeof window.handleReply === 'function') window.handleReply(frame.querySelector('[data-thread-reply-data]'), 'forward');
    });

    if (cycleThemeBtn) {
      addSep();
      addMenuItem(contrastIconSvg(), '切换正文日/夜间模式', function () {
        cycleThemeBtn.click();
      });
    }

    if (foldedNative.length) {
      addSep();
      for (var k = 0; k < foldedNative.length; k++) {
        (function (entry) {
          addMenuItem(entry.svgHtml, entry.label, function () {
            entry.btn.click();
          });
        })(foldedNative[k]);
      }
    }

    document.body.appendChild(menu);

    moreBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      menu.classList.toggle('is-open');
    });
  }

  /* ========================================================================
     Chat Conversation Window Engine for Multi-Message Email Threads
     - Auto-activates whenever a thread has >= 2 messages (replies present)
     - 1-click Segmented Switcher ("对话" | "原文") preserves original cross-section
     - Strips quoted history via Gofer's native <span data-gofer-quote-start>
       plus fallback parsers (QQ Mail / Gmail / Outlook / Chinese & English quotes)
     - Bottom iMessage-style quick-reply composer calling Gofer's native /compose
     ======================================================================== */
  var chatBodyCache = new Map();
  var chatModePrefByThread = new Map();
  var CHAT_CACHE_MAX = 120;

  function chatBubbleIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>';
  }

  function docOriginalIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
  }

  function sendArrowIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
  }

  function expandComposerIconSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
  }

  function escapeChatHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isSentFolderName(folder) {
    var f = String(folder || '').trim().toLowerCase();
    return f === 'sent' || f === '已发送' || f === '已发邮件' || f === 'sent mail' || f === 'sent messages' || f === 'sent items';
  }

  function extractThreadCardMeta(card) {
    var emailId = card.getAttribute('data-thread-card') || '';
    var avatarEl = card.querySelector('[data-contact-avatar]');
    var fromEmail = (avatarEl && avatarEl.getAttribute('data-avatar-email')) || '';
    var avatarImg = avatarEl ? avatarEl.querySelector('img') : null;
    var avatarImgSrc = avatarImg ? avatarImg.getAttribute('src') || '' : '';
    var avatarFallbackEl = avatarEl ? avatarEl.querySelector('[data-avatar-fallback]') : null;
    var avatarInitials = avatarFallbackEl ? avatarFallbackEl.textContent.trim() : (fromEmail ? fromEmail.slice(0, 2).toUpperCase() : '?');

    var fromField = card.querySelector('[data-mail-field="from"]:not(.mail-view-field-label)');
    var senderName = '';
    if (fromField) {
      var nameSpan = fromField.querySelector('span:first-child');
      senderName = (nameSpan ? nameSpan.textContent : fromField.textContent).trim();
    }
    if (!senderName) senderName = fromEmail || '发件人';

    var folderChip = card.querySelector('[data-mail-field="folder"]:not(.mail-view-field-label)');
    var folderName = folderChip ? folderChip.textContent.trim() : '';

    var dateField = card.querySelector('[data-mail-field="date"]:not(.mail-view-field-label)');
    var dateText = dateField ? dateField.textContent.trim() : '';

    var isCurrent = Boolean(card.querySelector('.mail-view-current-marker'));
    var isMe = isSentFolderName(folderName);

    var replyDataEl = card.querySelector('[data-thread-reply-data]');
    var accountId = (replyDataEl && replyDataEl.getAttribute('data-account-id')) || '';

    // Collect attachment links if present on the card
    var attachments = [];
    var seenHref = {};
    var attLinks = card.querySelectorAll('a[href*="/attachment"], a[download]');
    for (var i = 0; i < attLinks.length; i++) {
      var a = attLinks[i];
      var href = a.getAttribute('href') || '';
      if (!href || seenHref[href]) continue;
      seenHref[href] = true;
      var label = (a.textContent || '').replace(/\s+/g, ' ').trim() || '附件';
      attachments.push({ href: href, label: label.slice(0, 48) });
    }

    return {
      emailId: emailId,
      card: card,
      fromEmail: fromEmail,
      senderName: senderName,
      avatarImgSrc: avatarImgSrc,
      avatarInitials: avatarInitials,
      folderName: folderName,
      dateText: dateText,
      isCurrent: isCurrent,
      isMe: isMe,
      accountId: accountId,
      replyDataEl: replyDataEl,
      attachments: attachments,
    };
  }

  function trimTrailingEmptyNodes(root) {
    while (root.lastChild) {
      var n = root.lastChild;
      if (n.nodeType === 3 && !n.nodeValue.trim()) {
        root.removeChild(n);
      } else if (n.nodeType === 1 && (n.tagName === 'BR' || (!n.textContent.trim() && !n.querySelector('img,table,hr')))) {
        root.removeChild(n);
      } else {
        break;
      }
    }
    while (root.firstChild) {
      var f = root.firstChild;
      if (f.nodeType === 3 && !f.nodeValue.trim()) {
        root.removeChild(f);
      } else if (f.nodeType === 1 && (f.tagName === 'BR' || (!f.textContent.trim() && !f.querySelector('img,table,hr')))) {
        root.removeChild(f);
      } else {
        break;
      }
    }
  }

  function removeFollowingSiblingsAndAscend(node, stopRoot, collectedQuotes) {
    var cur = node;
    while (cur && cur !== stopRoot) {
      var parent = cur.parentNode;
      if (!parent) break;
      var sib = cur;
      while (sib) {
        var next = sib.nextSibling;
        if (sib.textContent && sib.textContent.trim()) {
          collectedQuotes.push(sib.textContent.trim());
        }
        parent.removeChild(sib);
        sib = next;
      }
      // Ascend to parent and continue removing everything after parent up to stopRoot
      var anc = parent;
      while (anc && anc !== stopRoot) {
        var ancParent = anc.parentNode;
        if (!ancParent) break;
        var ancSib = anc.nextSibling;
        while (ancSib) {
          var nextAnc = ancSib.nextSibling;
          if (ancSib.textContent && ancSib.textContent.trim()) {
            collectedQuotes.push(ancSib.textContent.trim());
          }
          ancParent.removeChild(ancSib);
          ancSib = nextAnc;
        }
        anc = ancParent;
      }
      break;
    }
  }

  function parseAndStripEmailBody(rawHtml) {
    var parser = new DOMParser();
    var doc = parser.parseFromString(rawHtml || '', 'text/html');
    var body = doc.body;
    if (!body) return { html: '', text: '', quoteText: '' };

    // Remove non-content elements
    var bad = body.querySelectorAll('script, style, link, meta, iframe, object, embed, form');
    for (var i = 0; i < bad.length; i++) bad[i].remove();

    var quoteParts = [];

    // 1) Native Gofer quote marker: <span data-gofer-quote-start></span>
    var goferMarker = body.querySelector('[data-gofer-quote-start]');
    if (goferMarker) {
      removeFollowingSiblingsAndAscend(goferMarker, body, quoteParts);
    }

    // 2) Standard client quote blocks (Gmail / Yahoo / Outlook / blockquote)
    var qSelectors = '.gmail_quote, .gmail_extra, .yahoo_quoted, #divRplyFwdMsg, blockquote';
    var qNodes = body.querySelectorAll(qSelectors);
    for (var q = 0; q < qNodes.length; q++) {
      var qn = qNodes[q];
      if (!qn.isConnected) continue;
      // Also remove immediately preceding "On ... wrote:" / "于 ... 写道：" header paragraph
      var prev = qn.previousElementSibling;
      if (prev && /(?:写道|wrote|原始邮件|回复的原邮件|Original Message)/i.test(prev.textContent || '') && (prev.textContent || '').length < 220) {
        quoteParts.push(prev.textContent.trim());
        prev.remove();
      }
      if (qn.textContent && qn.textContent.trim()) quoteParts.push(qn.textContent.trim());
      qn.remove();
    }

    // 3) Fallback QQ Mail / 163 / Chinese inline quote dividers & signature tables
    var quoteLineRegex = /(?:^|\n)\s*(?:----\s*回复的原邮件\s*----|---\s*原始邮件\s---|-----\s*Original Message\s*-----|在\s*20\d{2}[\/\-年].{2,60}写道[:：]|于\s*20\d{2}[\/\-年].{2,60}写道[:：]|On\s+.{5,80}\bwrote:)/i;
    var qqSigRegex = /邮箱[:：]\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/;

    // Remove QQ signature card containers (usually a div/table containing "邮箱：xxx@xxx")
    var tables = body.querySelectorAll('table, div');
    for (var ti = 0; ti < tables.length; ti++) {
      var el = tables[ti];
      if (!el.isConnected || el === body) continue;
      var ttxt = (el.textContent || '').trim();
      if (ttxt.length > 0 && ttxt.length < 180 && qqSigRegex.test(ttxt) && !el.querySelector('p')) {
        // Check if this is purely a signature card (mostly email + name)
        var stripped = ttxt.replace(qqSigRegex, '').replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '').trim();
        if (stripped.length < 36) {
          quoteParts.push(ttxt);
          el.remove();
        }
      }
    }

    // Cut at inline text quote divider (e.g. "你好呀 在 2027/1/1 19:12, ... 写道: > 你好")
    var walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT, null);
    var textNodes = [];
    var tn;
    while ((tn = walker.nextNode())) textNodes.push(tn);
    for (var ni = 0; ni < textNodes.length; ni++) {
      var node = textNodes[ni];
      if (!node.isConnected) continue;
      var val = node.nodeValue || '';
      var m = val.match(quoteLineRegex);
      if (m && typeof m.index === 'number') {
        var before = val.slice(0, m.index);
        var after = val.slice(m.index).trim();
        if (after) quoteParts.push(after);
        node.nodeValue = before;
        // Remove all following siblings from this node AND all ancestor levels up to body
        if (node.nextSibling) {
          removeFollowingSiblingsAndAscend(node.nextSibling, body, quoteParts);
        } else if (node.parentNode && node.parentNode !== body) {
          var pAnc = node.parentNode;
          while (pAnc && pAnc !== body) {
            if (pAnc.nextSibling) {
              removeFollowingSiblingsAndAscend(pAnc.nextSibling, body, quoteParts);
              break;
            }
            pAnc = pAnc.parentNode;
          }
        }
        break;
      }
    }

    // 4) Sanitize attributes & normalize links/images
    var allEls = body.querySelectorAll('*');
    for (var ai = 0; ai < allEls.length; ai++) {
      var item = allEls[ai];
      var attrs = Array.from(item.attributes);
      for (var bi = 0; bi < attrs.length; bi++) {
        var aname = attrs[bi].name.toLowerCase();
        var aval = attrs[bi].value || '';
        if (aname.indexOf('on') === 0 || aname === 'style' || aname === 'class' || aname === 'width' || aname === 'height' || aname === 'bgcolor') {
          item.removeAttribute(attrs[bi].name);
        } else if ((aname === 'href' || aname === 'src') && /^\s*javascript:/i.test(aval)) {
          item.removeAttribute(attrs[bi].name);
        }
      }
      if (item.tagName === 'A' && item.getAttribute('href')) {
        item.setAttribute('target', '_blank');
        item.setAttribute('rel', 'noopener noreferrer');
      }
    }

    trimTrailingEmptyNodes(body);

    var cleanText = (body.textContent || '').replace(/\s+/g, ' ').trim();
    var cleanHtml = body.innerHTML.trim();
    var quoteText = quoteParts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { html: cleanHtml, text: cleanText, quoteText: quoteText };
  }

  function fetchChatMessageBody(emailId) {
    if (chatBodyCache.has(emailId)) {
      return Promise.resolve(chatBodyCache.get(emailId));
    }
    return fetch('/email/' + encodeURIComponent(emailId) + '/body', { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (raw) {
        var parsed = parseAndStripEmailBody(raw);
        if (chatBodyCache.size >= CHAT_CACHE_MAX) {
          var firstKey = chatBodyCache.keys().next().value;
          if (firstKey) chatBodyCache.delete(firstKey);
        }
        chatBodyCache.set(emailId, parsed);
        return parsed;
      })
      .catch(function () {
        return { html: '', text: '', quoteText: '', failed: true };
      });
  }

  function switchThreadMode(threadFrame, mode, focusEmailId) {
    var threadKey = threadFrame.getAttribute('data-ios-thread-key') || 'default';
    chatModePrefByThread.set(threadKey, mode);

    var isChat = mode === 'chat';
    threadFrame.classList.toggle('ios-chat-mode-active', isChat);

    var sw = threadFrame.querySelector('.ios-thread-mode-switch');
    if (sw) {
      var btns = sw.querySelectorAll('.ios-thread-mode-btn');
      for (var i = 0; i < btns.length; i++) {
        var active = btns[i].getAttribute('data-mode') === mode;
        btns[i].classList.toggle('is-active', active);
        btns[i].setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    }

    if (isChat) {
      var msgBox = threadFrame.querySelector('.ios-chat-messages');
      if (msgBox) {
        requestAnimationFrame(function () {
          msgBox.scrollTop = msgBox.scrollHeight;
        });
      }
    } else if (focusEmailId) {
      var targetCard = threadFrame.querySelector('.mail-thread-card[data-thread-card="' + focusEmailId + '"]');
      if (targetCard) {
        var det = targetCard.querySelector('details');
        if (det && !det.open) det.open = true;
        requestAnimationFrame(function () {
          targetCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    }
  }

  function buildChatBubbleRow(meta, isGroupStart, threadFrame) {
    var row = document.createElement('div');
    row.className = 'ios-chat-row ' + (meta.isMe ? 'is-me' : 'is-them') + (isGroupStart ? ' is-group-start' : '');
    row.setAttribute('data-chat-email-id', meta.emailId);

    if (!meta.isMe) {
      var avCol = document.createElement('div');
      avCol.className = 'ios-chat-avatar-col';
      if (isGroupStart) {
        var av = document.createElement('div');
        av.className = 'ios-chat-avatar';
        if (meta.avatarImgSrc) {
          var img = document.createElement('img');
          img.src = meta.avatarImgSrc;
          img.alt = meta.senderName;
          av.appendChild(img);
        } else {
          av.textContent = meta.avatarInitials || '?';
        }
        avCol.appendChild(av);
      }
      row.appendChild(avCol);
    }

    var col = document.createElement('div');
    col.className = 'ios-chat-bubble-col';

    if (!meta.isMe && isGroupStart) {
      var nameEl = document.createElement('div');
      nameEl.className = 'ios-chat-sender-name';
      nameEl.textContent = meta.senderName;
      col.appendChild(nameEl);
    }

    var bubble = document.createElement('div');
    bubble.className = 'ios-chat-bubble';

    var bodyEl = document.createElement('div');
    bodyEl.className = 'ios-chat-body';
    bodyEl.innerHTML = '<span class="ios-chat-loading">正在加载消息…</span>';
    bubble.appendChild(bodyEl);

    if (meta.attachments && meta.attachments.length) {
      var attWrap = document.createElement('div');
      attWrap.className = 'ios-chat-attachments';
      for (var i = 0; i < meta.attachments.length; i++) {
        var att = meta.attachments[i];
        var link = document.createElement('a');
        link.className = 'ios-chat-attach-chip';
        link.href = att.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '📎 ' + att.label;
        attWrap.appendChild(link);
      }
      bubble.appendChild(attWrap);
    }

    col.appendChild(bubble);

    var footer = document.createElement('div');
    footer.className = 'ios-chat-meta';
    var timeShort = meta.dateText ? meta.dateText.replace(/^\d{4}年/, '') : '';
    var timeSpan = document.createElement('span');
    timeSpan.textContent = timeShort;
    footer.appendChild(timeSpan);

    var origBtn = document.createElement('button');
    origBtn.type = 'button';
    origBtn.className = 'ios-chat-orig-link';
    origBtn.textContent = '原文 ↗';
    origBtn.title = '切换到原始邮件横截面并定位到此封邮件';
    origBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      switchThreadMode(threadFrame, 'original', meta.emailId);
    });
    footer.appendChild(origBtn);

    col.appendChild(footer);
    row.appendChild(col);
    return { row: row, col: col, bubble: bubble, bodyEl: bodyEl, footer: footer };
  }

  function renderParsedIntoBubble(job, parsed) {
    var bodyEl = job.bodyEl;
    bodyEl.innerHTML = '';
    if (parsed.html && parsed.text) {
      bodyEl.innerHTML = parsed.html;
    } else if (parsed.text) {
      var p = document.createElement('p');
      p.textContent = parsed.text;
      bodyEl.appendChild(p);
    } else if (parsed.quoteText) {
      var hint = document.createElement('p');
      hint.style.opacity = '0.82';
      hint.textContent = '（仅包含引用或转发内容，点下方「引用」展开）';
      bodyEl.appendChild(hint);
    } else {
      var empty = document.createElement('p');
      empty.style.opacity = '0.78';
      empty.textContent = parsed.failed ? '正文加载失败，请点「原文 ↗」查看' : '（无纯文本正文，可点「原文 ↗」查看完整排版）';
      bodyEl.appendChild(empty);
    }

    if (parsed.quoteText) {
      var qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'ios-chat-orig-link';
      qBtn.textContent = '··· 引用';
      var qBox = document.createElement('div');
      qBox.className = 'ios-chat-quote-box';
      qBox.hidden = true;
      qBox.textContent = parsed.quoteText.slice(0, 2000) + (parsed.quoteText.length > 2000 ? '\n…（更多内容请切「原文 ↗」查看）' : '');
      qBtn.addEventListener('click', function () {
        var open = qBox.hidden;
        qBox.hidden = !open;
        qBtn.textContent = open ? '收起引用' : '··· 引用';
      });
      job.footer.appendChild(qBtn);
      job.col.appendChild(qBox);
    }
  }

  function createChatComposer(threadFrame, chronologicalMetas, messagesEl) {
    // Choose reply target: prefer latest received message so To is counterparty; fallback to latest message
    var replyTarget = chronologicalMetas[chronologicalMetas.length - 1];
    for (var i = chronologicalMetas.length - 1; i >= 0; i--) {
      if (!chronologicalMetas[i].isMe) {
        replyTarget = chronologicalMetas[i];
        break;
      }
    }

    var peerLabel = replyTarget && !replyTarget.isMe ? replyTarget.senderName : '会话';
    var composer = document.createElement('div');
    composer.className = 'ios-chat-composer';

    var fullBtn = document.createElement('button');
    fullBtn.type = 'button';
    fullBtn.className = 'ios-chat-composer-full-btn';
    fullBtn.title = '打开完整编辑器（添加附件/抄送/富文本）';
    fullBtn.setAttribute('aria-label', '完整编辑器');
    fullBtn.innerHTML = expandComposerIconSvg();

    var input = document.createElement('textarea');
    input.className = 'ios-chat-composer-input';
    input.rows = 1;
    input.placeholder = isMobileViewport()
      ? ('回复 ' + peerLabel + '…')
      : ('回复 ' + peerLabel + '…（Ctrl+Enter 发送）');

    var sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'ios-chat-composer-send-btn';
    sendBtn.title = '立即发送回复';
    sendBtn.setAttribute('aria-label', '发送');
    sendBtn.disabled = true;
    sendBtn.innerHTML = sendArrowIconSvg();

    function autoGrow() {
      input.style.height = 'auto';
      input.style.height = Math.min(120, Math.max(36, input.scrollHeight)) + 'px';
      sendBtn.disabled = !input.value.trim();
    }
    input.addEventListener('input', autoGrow);

    function fetchReplySource() {
      var anchor = replyTarget && replyTarget.replyDataEl;
      var url = '/api/compose/source?email_id=' + encodeURIComponent(replyTarget.emailId);
      if (anchor && typeof window.composeSourceURL === 'function') {
        url = window.composeSourceURL(anchor);
      }
      return fetch(url, { credentials: 'same-origin' }).then(function (r) {
        if (!r.ok) throw new Error('获取回复上下文失败');
        return r.json();
      });
    }

    fullBtn.addEventListener('click', function () {
      var draftText = input.value.trim();
      if (typeof window.openComposePrefill === 'function' && typeof window.composeValuesFromSource === 'function') {
        fetchReplySource()
          .then(function (src) {
            var vals = window.composeValuesFromSource(src, 'reply');
            if (!vals.to && src.to) vals.to = src.to;
            if (draftText) {
              vals.body = draftText + '\n\n' + (vals.body || '');
              if (vals.html_body) {
                vals.html_body = '<p>' + escapeChatHtml(draftText).replace(/\n/g, '<br>') + '</p>' + vals.html_body;
              }
            }
            window.openComposePrefill(vals, 'reply');
          })
          .catch(function () {
            if (typeof window.handleReply === 'function') {
              window.handleReply(replyTarget && replyTarget.replyDataEl, 'reply');
            }
          });
      } else if (typeof window.handleReply === 'function') {
        window.handleReply(replyTarget && replyTarget.replyDataEl, 'reply');
      }
    });

    var sending = false;
    function sendQuickReply() {
      var text = input.value.trim();
      if (!text || sending) return;
      sending = true;
      sendBtn.disabled = true;
      input.disabled = true;

      // Append optimistic blue bubble right away
      var optRow = document.createElement('div');
      optRow.className = 'ios-chat-row is-me is-group-start is-optimistic';
      optRow.innerHTML =
        '<div class="ios-chat-bubble-col">' +
          '<div class="ios-chat-bubble"><div class="ios-chat-body"><p>' + escapeChatHtml(text).replace(/\n/g, '<br>') + '</p></div></div>' +
          '<div class="ios-chat-meta"><span data-opt-status>发送中…</span></div>' +
        '</div>';
      messagesEl.appendChild(optRow);
      messagesEl.scrollTop = messagesEl.scrollHeight;

      fetchReplySource()
        .then(function (src) {
          var vals = typeof window.composeValuesFromSource === 'function'
            ? window.composeValuesFromSource(src, 'reply')
            : {
                account_id: src.account_id || replyTarget.accountId || '',
                identity_id: src.identity_id || '',
                source_email_id: String(src.email_id || replyTarget.emailId || ''),
                to: src.from_email || '',
                cc: '',
                bcc: '',
                subject: /^(Re:|回复[:：])/i.test(src.subject || '') ? src.subject : 'Re: ' + (src.subject || ''),
                body: '',
                html_body: '',
                compose_format: 'plain',
                compose_mode: 'reply',
                in_reply_to: src.message_id || '',
                references: src.references || src.message_id || '',
              };

          if (!vals.to && src.to) vals.to = src.to;
          if (!vals.to && src.from_email) vals.to = src.from_email;

          var htmlReply = '<p>' + escapeChatHtml(text).replace(/\n/g, '<br>') + '</p>';
          vals.body = text + (vals.body ? '\n\n' + vals.body : '');
          if (vals.compose_format === 'html' || vals.html_body) {
            vals.html_body = htmlReply + (vals.html_body || '');
          }

          var params = new URLSearchParams();
          var keys = ['account_id', 'identity_id', 'one_time_from', 'from_name', 'from_email', 'send_via', 'draft_id', 'source_email_id', 'to', 'cc', 'bcc', 'subject', 'body', 'html_body', 'compose_format', 'compose_mode', 'in_reply_to', 'references'];
          for (var ki = 0; ki < keys.length; ki++) {
            var k = keys[ki];
            if (vals[k] !== undefined && vals[k] !== null) {
              params.append(k, String(vals[k]));
            }
          }

          if (typeof window.showSendStatus === 'function') {
            window.showSendStatus('sending', '正在发送…');
          }

          return fetch('/compose', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params.toString(),
          }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) {
              if (!r.ok) throw new Error((j && j.error) || '发送失败 (HTTP ' + r.status + ')');
              return j;
            });
          });
        })
        .then(function (resp) {
          input.value = '';
          autoGrow();
          optRow.classList.remove('is-optimistic');
          var stEl = optRow.querySelector('[data-opt-status]');
          if (stEl) stEl.textContent = '刚刚 · 已发送';
          if (resp && resp.send_id && typeof window.startOutgoingSendPolling === 'function') {
            window.startOutgoingSendPolling(resp.send_id);
            if (typeof window.fetchOutgoingSendStatus === 'function') {
              window.fetchOutgoingSendStatus(resp.send_id).catch(function () {});
            }
          } else if (typeof window.showSendStatus === 'function') {
            window.showSendStatus('sent', '已发送');
          }
        })
        .catch(function (err) {
          optRow.remove();
          if (typeof window.showSendStatus === 'function') {
            window.showSendStatus('failed', (err && err.message) || '发送失败');
          } else {
            alert((err && err.message) || '发送失败');
          }
        })
        .finally(function () {
          sending = false;
          input.disabled = false;
          autoGrow();
          input.focus();
        });
    }

    sendBtn.addEventListener('click', sendQuickReply);
    input.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        sendQuickReply();
      }
    });

    composer.appendChild(fullBtn);
    composer.appendChild(input);
    composer.appendChild(sendBtn);
    return composer;
  }

  function enhanceThreadChatView() {
    if (!isPracticalActive()) return;
    var mailView = document.getElementById('mail-view');
    if (!mailView) return;
    var threadFrame = mailView.querySelector('.mail-view-thread-frame');
    if (!threadFrame) return;

    var cards = Array.from(threadFrame.querySelectorAll('.mail-thread-card[data-thread-card]'));
    // Only auto-enable chat conversation mode when replies exist (>= 2 messages)
    if (cards.length < 2) return;

    var threadKey = cards.map(function (c) { return c.getAttribute('data-thread-card'); }).join(',');
    if (threadFrame.getAttribute('data-ios-chat-built') === threadKey) return;
    threadFrame.setAttribute('data-ios-chat-built', threadKey);
    threadFrame.setAttribute('data-ios-thread-key', threadKey);

    // 1. Mount Apple Segmented Switcher ("对话" | "原文") into thread header bar
    var oldSw = threadFrame.querySelector('.ios-thread-mode-switch');
    if (oldSw) oldSw.remove();

    var sw = document.createElement('div');
    sw.className = 'ios-thread-mode-switch';
    sw.setAttribute('role', 'group');
    sw.setAttribute('aria-label', '视图模式切换');

    var btnChat = document.createElement('button');
    btnChat.type = 'button';
    btnChat.className = 'ios-thread-mode-btn is-active';
    btnChat.setAttribute('data-mode', 'chat');
    btnChat.innerHTML = chatBubbleIconSvg() + '<span>对话</span>';

    var btnOrig = document.createElement('button');
    btnOrig.type = 'button';
    btnOrig.className = 'ios-thread-mode-btn';
    btnOrig.setAttribute('data-mode', 'original');
    btnOrig.innerHTML = docOriginalIconSvg() + '<span>原文</span>';

    btnChat.addEventListener('click', function () { switchThreadMode(threadFrame, 'chat'); });
    btnOrig.addEventListener('click', function () { switchThreadMode(threadFrame, 'original'); });
    sw.appendChild(btnChat);
    sw.appendChild(btnOrig);

    var countEl = threadFrame.querySelector('[data-thread-count]');
    var headerBar = (countEl && countEl.parentElement) || threadFrame.querySelector('.mail-view-thread-toolbar .mail-view-content');
    if (headerBar) {
      headerBar.appendChild(sw);
    }

    // 2. Build Chat Stage (oldest at top -> newest at bottom)
    var oldStage = threadFrame.querySelector('.ios-chat-stage');
    if (oldStage) oldStage.remove();

    var stage = document.createElement('div');
    stage.className = 'ios-chat-stage';

    var messagesEl = document.createElement('div');
    messagesEl.className = 'ios-chat-messages';

    var metas = cards.map(extractThreadCardMeta).reverse();
    var lastDayKey = '';
    var lastSenderKey = '';
    var jobs = [];

    for (var i = 0; i < metas.length; i++) {
      var m = metas[i];
      var dayMatch = (m.dateText || '').match(/^\d{4}年\d{1,2}月\d{1,2}日(?:\s*周.)?/);
      var dayKey = dayMatch ? dayMatch[0] : (m.dateText || '').slice(0, 12);
      if (dayKey && dayKey !== lastDayKey) {
        var divEl = document.createElement('div');
        divEl.className = 'ios-chat-time-divider';
        divEl.textContent = m.dateText || dayKey;
        messagesEl.appendChild(divEl);
        lastDayKey = dayKey;
        lastSenderKey = '';
      }
      var senderKey = (m.isMe ? 'ME:' : 'THEM:') + (m.fromEmail || m.senderName);
      var isGroupStart = senderKey !== lastSenderKey;
      lastSenderKey = senderKey;

      var built = buildChatBubbleRow(m, isGroupStart, threadFrame);
      messagesEl.appendChild(built.row);
      jobs.push({ meta: m, col: built.col, bubble: built.bubble, bodyEl: built.bodyEl, footer: built.footer });
    }

    stage.appendChild(messagesEl);
    stage.appendChild(createChatComposer(threadFrame, metas, messagesEl));

    var threadList = threadFrame.querySelector('[data-thread-list]');
    if (threadList && threadList.parentNode) {
      threadList.parentNode.insertBefore(stage, threadList);
    } else {
      threadFrame.appendChild(stage);
    }

    // 3. Auto-activate Chat Mode (unless user manually chose Original for this thread)
    var savedMode = chatModePrefByThread.get(threadKey) || 'chat';
    switchThreadMode(threadFrame, savedMode);

    // 4. Concurrently load & strip bodies (newest first so bottom visible messages appear instantly!)
    var orderedJobs = jobs.slice().reverse();
    var cursor = 0;
    var concurrency = 4;
    var doneCount = 0;

    function runNext() {
      if (cursor >= orderedJobs.length) return;
      var job = orderedJobs[cursor++];
      fetchChatMessageBody(job.meta.emailId).then(function (parsed) {
        if (!stage.isConnected) return;
        renderParsedIntoBubble(job, parsed);
        doneCount++;
        if (threadFrame.classList.contains('ios-chat-mode-active') && doneCount <= orderedJobs.length) {
          messagesEl.scrollTop = messagesEl.scrollHeight;
        }
        runNext();
      });
    }

    for (var w = 0; w < Math.min(concurrency, orderedJobs.length); w++) {
      runNext();
    }
  }

  var mailViewObserver = null;
  function observeMailViewMutations() {
    var mv = document.getElementById('mail-view');
    if (!mv || mv.__iosMvObserved) return;
    mv.__iosMvObserved = true;
    if (mailViewObserver) {
      try { mailViewObserver.disconnect(); } catch (e) {}
    }
    mailViewObserver = new MutationObserver(function () {
      requestAnimationFrame(function () {
        enhanceMobileMailReader();
        enhanceThreadChatView();
      });
    });
    mailViewObserver.observe(mv, { childList: true, subtree: false });
  }

  document.addEventListener('gofer:mail-view-closed', function () {
    closeReaderOverflowMenu();
    syncBodyClasses();
  });

  function mountThemeToggle() {
    if (!isPracticalActive()) return;
    if (document.getElementById('ios-theme-toggle-btn')) return;
    var sidebar = document.querySelector('aside.app-drawer');
    if (!sidebar) return;
    var headerRow = sidebar.querySelector('div > div.flex');
    if (!headerRow) return;
    var btn = document.createElement('button');
    btn.id = 'ios-theme-toggle-btn';
    btn.type = 'button';
    btn.className = 'ios-theme-pill';
    btn.addEventListener('click', toggleDarkMode);
    headerRow.appendChild(btn);
    syncThemeColor();
  }

  /* ========================================================================
     Sidebar Sub-Account Split Interaction (Left = Inbox, Right = Expand)
     ======================================================================== */
  function fallbackAccountLabel(accId) {
    if (!accId) return '邮箱';
    if (accId.indexOf('acc_') === 0) {
      var body = accId.slice(4);
      var parts = body.split('_');
      if (parts.length >= 3) return parts[0] + '@' + parts.slice(1).join('.');
      return body;
    }
    return accId;
  }

  function ensureAccountLabelNotEmpty(accountEl, toggleBtn, accId) {
    if (!toggleBtn) return;
    var labelSpan =
      toggleBtn.querySelector('span.ios-account-name') ||
      toggleBtn.querySelector('span.flex-1') ||
      toggleBtn.querySelector('span.truncate');
    if (labelSpan) {
      labelSpan.classList.add('ios-account-name');
      if (!labelSpan.textContent || !labelSpan.textContent.trim()) {
        var titleAttr = toggleBtn.getAttribute('title') || accountEl.getAttribute('data-account-email') || '';
        labelSpan.textContent = titleAttr.trim() || fallbackAccountLabel(accId);
      }
    }
  }

  var sidebarObserver = null;
  var sidebarSyncQueued = false;

  function observeSidebarMutations() {
    var root = document.getElementById('sidebar-app-body') || document.querySelector('aside.app-drawer');
    if (!root || root.__iosSidebarObserved) return;
    root.__iosSidebarObserved = true;
    if (sidebarObserver) {
      try { sidebarObserver.disconnect(); } catch (e) {}
    }
    sidebarObserver = new MutationObserver(function () {
      if (sidebarSyncQueued) return;
      sidebarSyncQueued = true;
      requestAnimationFrame(function () {
        sidebarSyncQueued = false;
        enhanceSidebarAccounts();
        mountMarkAllReadButton();
      });
    });
    sidebarObserver.observe(root, { childList: true, subtree: true });
  }

  function getInboxLink(accountEl) {
    return (
      accountEl.querySelector('a[data-folder-role="inbox"]') ||
      accountEl.querySelector('.sidebar-account-folders a[href]')
    );
  }

  function readUnreadCount(inboxLink) {
    if (!inboxLink) return '';
    var spans = inboxLink.querySelectorAll('span');
    for (var i = spans.length - 1; i >= 0; i--) {
      var t = (spans[i].textContent || '').trim();
      if (/^\d+\+?$/.test(t) && parseInt(t, 10) > 0) return t;
    }
    return '';
  }

  function setAccountCollapsed(accountEl, accId, collapsed, persist) {
    accountEl.setAttribute('data-ios-collapsed', collapsed ? 'true' : 'false');
    accountEl.setAttribute('data-sidebar-account-collapsed', collapsed ? 'true' : 'false');
    var toggleBtn = accountEl.querySelector(':scope > .sidebar-account-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (persist) {
      var map = loadExpandedMap();
      if (collapsed) delete map[accId];
      else map[accId] = true;
      saveExpandedMap(map);
    }
  }

  function syncActiveAccountHighlight() {
    var accounts = document.querySelectorAll('[data-sidebar-account]:not([data-sidebar-account="__unified__"])');
    for (var i = 0; i < accounts.length; i++) {
      var el = accounts[i];
      var inbox = getInboxLink(el);
      var isInboxActive = !!(
        inbox &&
        (inbox.getAttribute('aria-current') === 'page' ||
          inbox.getAttribute('data-active') === 'true' ||
          inbox.classList.contains('bg-sidebar-accent') ||
          (location.search && inbox.getAttribute('href') && location.pathname + location.search === inbox.getAttribute('href')))
      );
      el.classList.toggle('ios-account-inbox-active', isInboxActive);
      var badge = el.querySelector('.ios-account-unread-badge');
      var cnt = readUnreadCount(inbox);
      if (badge) {
        badge.textContent = cnt;
        badge.style.display = cnt ? 'inline-flex' : 'none';
      }
    }
  }

  var unifiedMoreExpanded = false;

  function isUnifiedPrimaryChild(child) {
    if (!child || child.nodeType !== 1) return true;
    if (child.id === 'ios-unified-more-toggle' || child.classList.contains('ios-unified-more-toggle')) return true;
    if (child.hasAttribute('data-sidebar-tag-group') || child.querySelector('[data-sidebar-tag-group], [data-sidebar-tag-toggle]')) {
      return true;
    }
    var link = child.matches('a[href]') ? child : child.querySelector('a[href]');
    if (!link) return false;
    var role = (link.getAttribute('data-folder-role') || '').toLowerCase();
    var fid = (link.getAttribute('data-folder-id') || '').toLowerCase();
    var href = (link.getAttribute('href') || '').toLowerCase();
    if (role === 'inbox' || role === 'sent') return true;
    if (fid === 'inbox' || fid === 'sent') return true;
    if (/^\/folder\/(inbox|sent)(?:$|[/?#])/.test(href) || href === '/') return true;
    return false;
  }

  function enhanceMobileUnifiedFolders() {
    if (!window.matchMedia || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    var unified = document.querySelector('[data-sidebar-account="__unified__"]');
    if (!unified) return;
    var inner = unified.querySelector('.sidebar-account-folders-inner') || unified.querySelector('.sidebar-account-folders');
    if (!inner) return;

    var children = Array.prototype.slice.call(inner.children);
    var secondaryCount = 0;
    var hasActiveSecondary = false;
    var firstSecondary = null;
    var tagGroup = null;

    for (var i = 0; i < children.length; i++) {
      var ch = children[i];
      if (ch.id === 'ios-unified-more-toggle') continue;
      if (ch.hasAttribute('data-sidebar-tag-group') || ch.querySelector('[data-sidebar-tag-group], [data-sidebar-tag-toggle]')) {
        tagGroup = ch;
        ch.classList.remove('ios-unified-secondary-folder');
        continue;
      }
      if (isUnifiedPrimaryChild(ch)) {
        ch.classList.remove('ios-unified-secondary-folder');
      } else {
        ch.classList.add('ios-unified-secondary-folder');
        secondaryCount++;
        if (!firstSecondary) firstSecondary = ch;
        if (ch.querySelector('[aria-current="page"], [data-active="true"], .bg-sidebar-accent')) {
          hasActiveSecondary = true;
        }
      }
    }

    var toggle = document.getElementById('ios-unified-more-toggle');
    if (secondaryCount === 0) {
      if (toggle) toggle.remove();
      return;
    }

    if (!toggle) {
      toggle = document.createElement('button');
      toggle.id = 'ios-unified-more-toggle';
      toggle.type = 'button';
      toggle.className = 'ios-unified-more-toggle';
      toggle.innerHTML =
        '<span class="ios-more-icon">' +
          '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M8 12h8"/></svg>' +
        '</span>' +
        '<span class="ios-more-label">更多文件夹</span>' +
        '<span class="ios-more-meta"></span>' +
        '<svg class="ios-more-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
      toggle.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        unifiedMoreExpanded = !unifiedMoreExpanded;
        inner.setAttribute('data-ios-unified-more-open', unifiedMoreExpanded ? 'true' : 'false');
        toggle.setAttribute('aria-expanded', unifiedMoreExpanded ? 'true' : 'false');
      });
    }

    // Keep ordering clean on mobile without redundant DOM moves:
    // Inbox -> Sent -> More Folders Toggle -> (folded secondary items) -> Tags
    if (firstSecondary) {
      if (toggle.parentNode !== inner || toggle.nextSibling !== firstSecondary) {
        inner.insertBefore(toggle, firstSecondary);
      }
    } else if (toggle.parentNode !== inner) {
      if (tagGroup) inner.insertBefore(toggle, tagGroup);
      else inner.appendChild(toggle);
    }

    for (var j = 0; j < children.length; j++) {
      var c2 = children[j];
      if (c2 === toggle || c2 === tagGroup || c2.classList.contains('ios-unified-secondary-folder')) continue;
      if (isUnifiedPrimaryChild(c2) && toggle.parentNode === inner) {
        if (toggle.compareDocumentPosition(c2) & 4) {
          inner.insertBefore(c2, toggle);
        }
      }
    }

    var meta = toggle.querySelector('.ios-more-meta');
    var nextMetaText = secondaryCount + ' 项';
    if (meta && meta.textContent !== nextMetaText) meta.textContent = nextMetaText;
    toggle.classList.toggle('ios-has-active-child', hasActiveSecondary);
    var openStr = unifiedMoreExpanded ? 'true' : 'false';
    if (inner.getAttribute('data-ios-unified-more-open') !== openStr) {
      inner.setAttribute('data-ios-unified-more-open', openStr);
    }
    if (toggle.getAttribute('aria-expanded') !== openStr) {
      toggle.setAttribute('aria-expanded', openStr);
    }
  }

  function enhanceSidebarAccounts() {
    if (!isPracticalActive()) return;
    enhanceMobileUnifiedFolders();
    var expandedMap = loadExpandedMap();
    var accounts = document.querySelectorAll('[data-sidebar-account]:not([data-sidebar-account="__unified__"])');
    for (var i = 0; i < accounts.length; i++) {
      var accountEl = accounts[i];
      var accId = accountEl.getAttribute('data-sidebar-account');
      if (!accId) continue;
      var toggleBtn = accountEl.querySelector(':scope > .sidebar-account-toggle');
      if (!toggleBtn) continue;

      setAccountCollapsed(accountEl, accId, !expandedMap[accId], false);
      ensureAccountLabelNotEmpty(accountEl, toggleBtn, accId);

      if (toggleBtn.getAttribute('data-ios-split-bound') === '1') continue;
      toggleBtn.setAttribute('data-ios-split-bound', '1');

      var chevron = toggleBtn.querySelector('.sidebar-account-chevron');
      var inboxLink = getInboxLink(accountEl);

      var badge = document.createElement('span');
      badge.className = 'ios-account-unread-badge';
      var cnt = readUnreadCount(inboxLink);
      badge.textContent = cnt;
      badge.style.display = cnt ? 'inline-flex' : 'none';

      var chevronWrap = document.createElement('span');
      chevronWrap.className = 'ios-account-chevron-btn';
      chevronWrap.setAttribute('role', 'button');
      chevronWrap.setAttribute('tabindex', '0');
      chevronWrap.setAttribute('aria-label', '展开或收起文件夹');
      chevronWrap.setAttribute('title', '展开/收起子文件夹');

      if (chevron) {
        toggleBtn.insertBefore(badge, chevron);
        toggleBtn.insertBefore(chevronWrap, chevron);
        chevronWrap.appendChild(chevron);
      } else {
        toggleBtn.appendChild(badge);
        toggleBtn.appendChild(chevronWrap);
      }

      (function (el, id, chev) {
        chev.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            ev.stopPropagation();
            var curCollapsed = el.getAttribute('data-ios-collapsed') !== 'false';
            setAccountCollapsed(el, id, !curCollapsed, true);
          }
        });
      })(accountEl, accId, chevronWrap);
    }
    syncActiveAccountHighlight();
  }

  window.addEventListener(
    'click',
    function (ev) {
      if (!isPracticalActive()) return;
      var target = ev.target;
      if (!target || !target.closest) return;
      var toggleBtn = target.closest('.sidebar-account-toggle');
      if (!toggleBtn) return;
      var accountEl = toggleBtn.closest('[data-sidebar-account]');
      if (!accountEl) return;
      var accId = accountEl.getAttribute('data-sidebar-account');
      if (!accId || accId === '__unified__') return;

      ev.preventDefault();
      ev.stopImmediatePropagation();
      ev.stopPropagation();

      if (target.closest('.ios-account-chevron-btn, .sidebar-account-chevron')) {
        var curCollapsed = accountEl.getAttribute('data-ios-collapsed') !== 'false';
        setAccountCollapsed(accountEl, accId, !curCollapsed, true);
        return;
      }

      var inbox = getInboxLink(accountEl);
      if (inbox) {
        inbox.click();
        setTimeout(syncActiveAccountHighlight, 120);
        if (window.innerWidth < 1024) {
          var closeBackdrop = document.querySelector('[data-mobile-nav-close]');
          if (closeBackdrop) closeBackdrop.click();
        }
      }
    },
    true
  );

  /* ========================================================================
     High-FPS VirtualMailList Optimization & Proactive Async Preloading
     ======================================================================== */
  function patchVirtualMailList() {
    var scrollEl = document.getElementById('mail-list-scroll');
    if (!scrollEl || !scrollEl._virtualMailList) return false;
    var vml = scrollEl._virtualMailList;
    if (vml.__iosSmoothPatched) return true;
    vml.__iosSmoothPatched = true;
    var initRootPx = parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
    if (typeof vml.itemHeight === 'number' && vml.itemHeight > 0 && vml.viewMode !== 'table') {
      vml._iosOrigItemRem = vml.itemHeight / initRootPx;
    }

    // 1. Larger overscan, expanded chunk cache & ZERO sluggish FLIP/WAAPI row transitions!
    var TARGET_OVERSCAN = 18;
    var HYSTERESIS_MARGIN = 6;
    var LOOKAHEAD_ROWS = 120;
    var INITIAL_PRELOAD_TARGET = 350;

    vml.overscan = TARGET_OVERSCAN;
    vml.chunkBuffer = 10;
    vml.poolSlack = 10;
    vml.loadingSkeletonMinDuration = 0; // Never artificially stall for 180ms!

    // Eliminate expensive getBoundingClientRect() + WAAPI row-cloning animations on folder/filter/refresh!
    vml.prefersReducedMotion = function () { return true; };
    vml.captureListTransition = function () { return null; };
    vml.animateListTransition = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };
    vml.animateRenderedRows = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };
    vml.fanInRows = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };

    var origApplyDensity = vml.applyPaneLayoutDensity ? vml.applyPaneLayoutDensity.bind(vml) : null;
    if (origApplyDensity) {
      vml.applyPaneLayoutDensity = function () {
        var stacked = this.isStackedPaneLayout && this.isStackedPaneLayout();
        var nextOverscan = stacked ? 12 : TARGET_OVERSCAN;
        var nextChunk = stacked ? 80 : 100;
        if (this.overscan !== nextOverscan || this.chunkSize !== nextChunk) {
          this.overscan = nextOverscan;
          this.chunkSize = nextChunk;
          this.chunkBuffer = 10;
          this.poolSlack = 10;
        }
      };
    }

    // Track scroll-active state cleanly (passive listener!)
    var isScrolling = false;
    var scrollIdleTimer = null;
    var pendingHtmxRows = new Set();
    var renderedStart = -1;
    var renderedEnd = -1;
    var preloadInFlight = false;
    var preloadGen = 0;

    function flushPendingHtmx() {
      if (pendingHtmxRows.size === 0) return;
      var rows = Array.from(pendingHtmxRows);
      pendingHtmxRows.clear();
      rIC(function () {
        if (typeof window.htmx === 'undefined') return;
        for (var i = 0; i < rows.length; i++) {
          if (rows[i] && rows[i].isConnected) {
            window.htmx.process(rows[i]);
          }
        }
      });
    }

    // Capture-phase click guard: if user clicks a row before deferred htmx.process ran, process immediately!
    if (!scrollEl.__iosClickGuard) {
      scrollEl.__iosClickGuard = true;
      scrollEl.addEventListener(
        'click',
        function (ev) {
          var link = ev.target && ev.target.closest && ev.target.closest('.mail-list-item > a[hx-get], .thread-sub-item > a[hx-get]');
          if (!link || typeof window.htmx === 'undefined') return;
          if (!link['htmx-internal-data']) {
            var rowWrap = link.closest('.mail-list-item') || link.parentElement;
            if (rowWrap) window.htmx.process(rowWrap);
          }
        },
        true
      );
    }

    scrollEl.addEventListener(
      'scroll',
      function () {
        if (!isScrolling) {
          isScrolling = true;
          scrollEl.classList.add('ios-scrolling');
        }
        clearTimeout(scrollIdleTimer);
        scrollIdleTimer = setTimeout(function () {
          isScrolling = false;
          scrollEl.classList.remove('ios-scrolling');
          flushPendingHtmx();
          maybeSilentPreloadAhead();
        }, 120);
      },
      { passive: true }
    );

    // 2. Silent Proactive Async Chunk Preloader (NO skeleton flash, NO scrollTop jump!)
    async function silentFetchChunk(start, limit, gen) {
      if (preloadInFlight) return false;
      if (vml.navigationMode === 'pagination') return false;
      if (start < 0 || start >= vml.totalCount) return false;
      var end = Math.min(vml.totalCount - 1, start + limit - 1);
      if (end < start) return false;
      if (typeof vml.findGaps === 'function' && vml.findGaps(start, end).length === 0) return false;

      preloadInFlight = true;
      try {
        var url = vml.itemsURLForView(vml.viewMode, start, end - start + 1);
        var html = await vml.fetchHTML(url);
        if (gen !== preloadGen) return false;
        vml.ingestHTML(html);
        // Smoothly grow scroll container height without jumping user's scrollTop!
        if (vml.itemsContainer) {
          var nextH = vml.totalHeight() + 'px';
          if (vml.itemsContainer.style.height !== nextH) {
            vml.itemsContainer.style.height = nextH;
          }
        }
        // Only refresh rendered rows if viewport is near the newly loaded range
        if (!isScrolling) {
          vml.prevFirst = null;
          vml.prevLast = null;
          vml.render();
        }
        return true;
      } catch (e) {
        return false;
      } finally {
        preloadInFlight = false;
      }
    }

    function maybeSilentPreloadAhead(visLast) {
      if (preloadInFlight || vml.navigationMode === 'pagination') return;
      if (!vml.hasMore && vml.effectiveCount >= vml.totalCount) return;
      if (vml.totalCount <= vml.effectiveCount) return;

      var curLast = typeof visLast === 'number'
        ? visLast
        : vml.positionAtOffset(Math.min(vml.totalHeight(), scrollEl.scrollTop + scrollEl.clientHeight));

      // Trigger silent lookahead whenever user is within LOOKAHEAD_ROWS of frontierDown
      // OR during initial warm-up up to INITIAL_PRELOAD_TARGET emails!
      var needLookahead = vml.frontierDown < vml.totalCount - 1 && curLast >= vml.frontierDown - LOOKAHEAD_ROWS;
      var needInitialWarmup = !isScrolling && vml.frontierDown + 1 < Math.min(vml.totalCount, INITIAL_PRELOAD_TARGET);

      if (needLookahead || needInitialWarmup) {
        var gen = preloadGen;
        var nextStart = vml.frontierDown + 1;
        silentFetchChunk(nextStart, vml.chunkSize || 100, gen).then(function (fetched) {
          if (fetched && gen === preloadGen && !isScrolling && vml.frontierDown + 1 < Math.min(vml.totalCount, INITIAL_PRELOAD_TARGET)) {
            setTimeout(function () { rIC(function () { maybeSilentPreloadAhead(); }); }, 140);
          }
        });
      }
    }

    // Pause competing hidden table-view mirror fetches while scrolling
    var origQueueOther = vml.queueOtherViewRows ? vml.queueOtherViewRows.bind(vml) : null;
    if (origQueueOther) {
      vml.queueOtherViewRows = function (p, t) {
        if (isScrolling) return;
        return origQueueOther(p, t);
      };
    }

    // Reset preload generation when switching folder/resetting list
    var origReset = vml.reset ? vml.reset.bind(vml) : null;
    if (origReset) {
      vml.reset = function () {
        preloadGen++;
        renderedStart = -1;
        renderedEnd = -1;
        pendingHtmxRows.clear();
        var r = origReset.apply(this, arguments);
        setTimeout(function () { rIC(function () { maybeSilentPreloadAhead(); }); }, 180);
        return r;
      };
    }

    // Hook stampRow so EVERY pooled/recycled virtual mail card gets inline sender email right after subject!
    if (typeof vml.stampRow === 'function' && !vml.stampRow.__iosSenderHooked) {
      var origStampRow = vml.stampRow.bind(vml);
      vml.stampRow = function (shell, index) {
        var didStamp = origStampRow(shell, index);
        if (shell && this.viewMode !== 'table') {
          enhanceMailCardsIn(shell);
        }
        return didStamp;
      };
      vml.stampRow.__iosSenderHooked = true;
    }

    // 3. Hysteresis Sliding-Window Render during Scroll (ZERO forced scrollTop reflow!)
    var origRender = vml.render.bind(vml);
    vml.render = function (opts) {
      var scrolling = !!(opts && opts.scrolling);
      if (!scrolling || this.effectiveCount === 0 || this.navigationMode === 'pagination') {
        var res = origRender(opts);
        renderedStart = typeof this.prevFirst === 'number' ? this.prevFirst : -1;
        renderedEnd = typeof this.prevLast === 'number' ? this.prevLast : -1;
        if (this.viewMode !== 'table' && this.itemsContainer) {
          enhanceMailCardsIn(this.itemsContainer);
        }
        return res;
      }

      this.applyPaneLayoutDensity();
      this.updateStickySearchGroup();

      var i = this.container.scrollTop;
      var a = this.container.clientHeight;
      this._rebuildOffsets();

      var visFirst = this.positionAtOffset(Math.max(0, i));
      var maxIdx = this.windowStart + this.effectiveCount - 1;
      var visLast = Math.min(this.positionAtOffset(Math.min(this.totalHeight(), i + a)), maxIdx);

      // Proactively prefetch next chunk BEFORE hitting bottom edge!
      if (this.frontierDown < this.totalCount - 1 && visLast >= this.frontierDown - LOOKAHEAD_ROWS) {
        maybeSilentPreloadAhead(visLast);
      }

      // Hysteresis: if viewport is still comfortably inside already-stamped range, do ZERO DOM mutations!
      var hasValidRange = renderedStart >= 0 && renderedEnd >= renderedStart;
      var safeTop = renderedStart <= this.windowStart || visFirst >= renderedStart + HYSTERESIS_MARGIN;
      var safeBot = renderedEnd >= maxIdx || visLast <= renderedEnd - HYSTERESIS_MARGIN;
      if (hasValidRange && safeTop && safeBot) {
        this.maybeLoadAtEdges(visFirst, visLast);
        return;
      }

      var l = this.positionAtOffset(Math.max(0, i - this.overscan * this.itemHeight));
      var d = Math.min(this.positionAtOffset(Math.min(this.totalHeight(), i + a + this.overscan * this.itemHeight)), maxIdx);

      this.prevFirst = l;
      this.prevLast = d;
      renderedStart = l;
      renderedEnd = d;

      this.ensureRangeLoaded(l, d);
      this.maybeLoadAtEdges(l, d);

      var c = this.totalHeight() + 'px';
      if (this.itemsContainer.style.height !== c) this.itemsContainer.style.height = c;

      this._renderDepth = (this._renderDepth || 0) + 1;
      var stamped;
      try {
        stamped = this.renderPooled(l, d);
      } finally {
        this._renderDepth--;
        this._measuredDuringRender = false;
      }

      if (stamped && stamped.length) {
        for (var f = 0; f < stamped.length; f++) {
          if (typeof window.syncMailRowSelection === 'function') window.syncMailRowSelection(stamped[f]);
          pendingHtmxRows.add(stamped[f]);
        }
      }
      // Deliberately NO `this.container.scrollTop !== i` read here (eliminates 120ms forced reflow!)
    };

    // Kick off initial render with larger overscan + idle background preloading
    syncVirtualListRowMetrics();
    enhanceMailCardsIn(scrollEl);
    rIC(function () {
      syncVirtualListRowMetrics();
      if (vml.effectiveCount > 0) {
        vml.prevFirst = null;
        vml.prevLast = null;
        vml.render();
      }
      enhanceMailCardsIn(scrollEl);
      setTimeout(function () { maybeSilentPreloadAhead(); }, 250);
    });

    return true;
  }

  function patchVirtualContactsList() {
    var scrollEl = document.getElementById('contacts-list-scroll');
    if (!scrollEl || !scrollEl._virtualContactsList) return false;
    var vcl = scrollEl._virtualContactsList;
    if (vcl.__iosSmoothPatched) return true;
    vcl.__iosSmoothPatched = true;
    vcl.loadingSkeletonMinDuration = 0;
    vcl.prefersReducedMotion = function () { return true; };
    vcl.captureListTransition = function () { return null; };
    vcl.animateListTransition = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };
    vcl.animateRenderedRows = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };
    vcl.fanInRows = function () {
      document.documentElement.classList.remove('mail-list-entering');
    };
    return true;
  }

  function ensureVirtualListPatched() {
    patchVirtualContactsList();
    if (patchVirtualMailList()) return;
    // Retry briefly if VirtualMailList initializes slightly after DOMContentLoaded
    var attempts = 0;
    var timer = setInterval(function () {
      attempts++;
      patchVirtualContactsList();
      if (patchVirtualMailList() || attempts > 20) clearInterval(timer);
    }, 150);
  }

  /* ========================================================================
     Practical Theme Picker ("实用") — 4th Visual Style alongside Built-in Themes
     - Preserves Classic / Minimal / Express / Custom themes 100% natively
     - Clones Gofer's native card markup so borders, hover, and radio rings
       blend seamlessly under every built-in theme
     ======================================================================== */
  function buildPracticalPreviewHtml() {
    return (
      '<div class="ios-prev-sidebar">' +
        '<div class="ios-prev-nav is-active"></div>' +
        '<div class="ios-prev-nav" style="width:68%"></div>' +
        '<div class="ios-prev-nav" style="width:78%"></div>' +
        '<div class="ios-prev-nav" style="width:55%;margin-top:auto"></div>' +
      '</div>' +
      '<div class="ios-prev-list">' +
        '<div class="ios-prev-row is-selected">' +
          '<span class="ios-prev-dot"></span>' +
          '<div class="ios-prev-lines"><div class="ios-prev-line"></div><div class="ios-prev-line is-muted"></div></div>' +
        '</div>' +
        '<div class="ios-prev-row">' +
          '<span class="ios-prev-dot"></span>' +
          '<div class="ios-prev-lines"><div class="ios-prev-line"></div><div class="ios-prev-line is-muted"></div></div>' +
        '</div>' +
        '<div class="ios-prev-row">' +
          '<div class="ios-prev-lines"><div class="ios-prev-line" style="width:80%"></div><div class="ios-prev-line is-muted"></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="ios-prev-pane">' +
        '<div class="ios-prev-bubbles">' +
          '<div class="ios-prev-bubble-them"></div>' +
          '<div class="ios-prev-bubble-me"></div>' +
          '<div class="ios-prev-bubble-them" style="width:56%"></div>' +
        '</div>' +
        '<div class="ios-prev-actions">' +
          '<div class="ios-prev-btn-primary"></div>' +
          '<div class="ios-prev-btn-ghost"></div>' +
        '</div>' +
      '</div>'
    );
  }

  function setThemeCardCheckedState(cardOrLabel, checked) {
    if (!cardOrLabel) return;
    var radio = cardOrLabel.querySelector('input[name="theme_style"]');
    if (radio) {
      radio.checked = !!checked;
      if (checked) radio.setAttribute('checked', '');
      else radio.removeAttribute('checked');
    }
    var item = cardOrLabel.querySelector('[data-slot="radio-group-item"]');
    if (item) {
      item.setAttribute('aria-checked', checked ? 'true' : 'false');
      item.setAttribute('tabindex', checked ? '0' : '-1');
      if (checked) {
        item.setAttribute('data-checked', '');
        item.setAttribute('data-composite-item-active', '');
        item.removeAttribute('data-unchecked');
      } else {
        item.removeAttribute('data-checked');
        item.removeAttribute('data-composite-item-active');
        item.setAttribute('data-unchecked', '');
      }
    }
    var indicator = cardOrLabel.querySelector('[data-slot="radio-group-indicator"]');
    if (indicator) {
      if (checked) {
        indicator.setAttribute('data-checked', '');
        indicator.removeAttribute('data-unchecked');
        indicator.removeAttribute('hidden');
      } else {
        indicator.removeAttribute('data-checked');
        indicator.setAttribute('data-unchecked', '');
        indicator.setAttribute('hidden', '');
      }
    }
  }

  function syncPracticalPickerUI() {
    var picker = document.querySelector('[data-theme-picker]');
    if (!picker) return;
    var practicalCard = picker.querySelector('[data-theme-card="practical"]');
    var practicalRadio = practicalCard && practicalCard.querySelector('input[name="theme_style"][data-ios-practical-radio="1"]');
    var practicalPrev = picker.querySelector('[data-theme-preview][data-theme="practical"]');
    var isDark = document.documentElement.classList.contains('dark');
    if (practicalPrev) {
      practicalPrev.classList.toggle('dark', isDark);
    }
    if (!practicalCard || !practicalRadio) return;

    var active = isPracticalActive();
    var allCards = document.querySelectorAll('[data-theme-card]');
    if (active) {
      for (var i = 0; i < allCards.length; i++) {
        setThemeCardCheckedState(allCards[i], allCards[i] === practicalCard);
      }
    } else {
      setThemeCardCheckedState(practicalCard, false);
      // Determine which native/custom card should be checked
      var curStyle = (typeof window.GoferSettings !== 'undefined' && typeof window.GoferSettings.get === 'function')
        ? (window.GoferSettings.get('theme_style') || 'classic')
        : (document.documentElement.getAttribute('data-theme') || 'classic');
      var curCustomId = (typeof window.GoferSettings !== 'undefined' && typeof window.GoferSettings.get === 'function')
        ? (window.GoferSettings.get('custom_theme_active') || '')
        : '';
      for (var k = 0; k < allCards.length; k++) {
        var c = allCards[k];
        if (c === practicalCard) continue;
        var r = c.querySelector('input[name="theme_style"]');
        if (!r) continue;
        var shouldCheck = false;
        if (curStyle === 'custom' && curCustomId) {
          shouldCheck = r.getAttribute('data-custom-theme-id') === curCustomId;
        } else {
          shouldCheck = !r.hasAttribute('data-custom-theme-id') && r.value === curStyle;
        }
        setThemeCardCheckedState(c, shouldCheck);
      }
    }
  }

  function mountPracticalThemeCard() {
    var picker = document.querySelector('[data-theme-picker]');
    if (!picker) return;
    picker.classList.add('ios-theme-picker-4col');

    if (!picker.querySelector('[data-theme-card="practical"]')) {
      var tpl =
        picker.querySelector('[data-theme-card="classic"]') ||
        picker.querySelector('[data-theme-card="minimal"]') ||
        picker.querySelector('[data-theme-card]');
      if (!tpl) return;

      var card = tpl.cloneNode(true);
      card.setAttribute('data-theme-card', 'practical');
      card.removeAttribute('data-custom-theme-id');

      // Remove top-right pencil / reset floating action buttons cloned from built-in cards
      var extraBtns = card.querySelectorAll('[data-theme-colors-edit], [data-theme-colors-discard], button');
      for (var b = 0; b < extraBtns.length; b++) {
        var holder = extraBtns[b].closest('div.absolute');
        if (holder && holder.parentNode === card) holder.remove();
        else extraBtns[b].remove();
      }

      var label = card.querySelector('label');
      if (label) {
        label.removeAttribute('for');
        label.id = 'templ-radio-practical-label';
      }

      var radioItem = card.querySelector('[data-slot="radio-group-item"]');
      if (radioItem) {
        radioItem.setAttribute('aria-labelledby', 'templ-radio-practical-label');
      }

      var radio = card.querySelector('input[name="theme_style"]');
      if (radio) {
        radio.value = 'practical';
        radio.removeAttribute('id');
        radio.removeAttribute('data-custom-theme-id');
        radio.removeAttribute('checked');
        radio.disabled = false;
        radio.setAttribute('data-ios-practical-radio', '1');
      }

      var prev = card.querySelector('[data-theme-preview]');
      if (prev) {
        prev.setAttribute('data-theme', 'practical');
        prev.removeAttribute('style');
        // Preserve Gofer's exact height & bottom margin (h-36 mb-2)
        prev.className = 'h-36 mb-2 overflow-hidden';
        if (document.documentElement.classList.contains('dark')) {
          prev.classList.add('dark');
        }
        prev.innerHTML = buildPracticalPreviewHtml();
      }

      // Replace title & subtitle spans that follow the preview element
      if (prev) {
        var titleEl = prev.nextElementSibling;
        var descEl = titleEl && titleEl.nextElementSibling;
        if (titleEl) titleEl.textContent = '实用';
        if (descEl) descEl.textContent = '清爽现代，效率增强';
      }

      setThemeCardCheckedState(card, isPracticalActive());
      picker.appendChild(card);
    }

    syncPracticalPickerUI();
  }

  function teardownPracticalEnhancements() {
    closeReaderOverflowMenu();
    applyDynamicViewportScale();

    var idsToRemove = [
      'ios-theme-toggle-btn',
      'ios-mobile-tabbar',
      'ios-mark-all-read-btn',
      'ios-mobile-mark-read-btn',
      'ios-reader-overflow-menu',
      'ios-desktop-mode-banner',
      'ios-unified-more-toggle'
    ];
    for (var i = 0; i < idsToRemove.length; i++) {
      var el = document.getElementById(idsToRemove[i]);
      if (el) el.remove();
    }

    // Restore split buttons class
    var splits = document.querySelectorAll('.ios-split-btn');
    for (var s = 0; s < splits.length; s++) splits[s].classList.remove('ios-split-btn');

    // Restore unified secondary folder classes
    var secFolders = document.querySelectorAll('.ios-unified-secondary-folder');
    for (var sf = 0; sf < secFolders.length; sf++) secFolders[sf].classList.remove('ios-unified-secondary-folder');
    var unifiedInners = document.querySelectorAll('[data-ios-unified-more-open]');
    for (var ui = 0; ui < unifiedInners.length; ui++) unifiedInners[ui].removeAttribute('data-ios-unified-more-open');

    // Restore sidebar sub-accounts to native Gofer state
    var accounts = document.querySelectorAll('[data-sidebar-account]:not([data-sidebar-account="__unified__"])');
    for (var a = 0; a < accounts.length; a++) {
      var acc = accounts[a];
      acc.classList.remove('ios-account-inbox-active');
      acc.removeAttribute('data-ios-collapsed');
      var toggleBtn = acc.querySelector(':scope > .sidebar-account-toggle');
      if (toggleBtn) {
        toggleBtn.removeAttribute('data-ios-split-bound');
        var badge = toggleBtn.querySelector('.ios-account-unread-badge');
        if (badge) badge.remove();
        var chevWrap = toggleBtn.querySelector('.ios-account-chevron-btn');
        if (chevWrap) {
          var innerChev = chevWrap.querySelector('.sidebar-account-chevron');
          if (innerChev) toggleBtn.insertBefore(innerChev, chevWrap);
          chevWrap.remove();
        }
      }
    }

    // Restore mail cards to native sender layout
    restoreMailCardsIn(document);

    // Restore multi-message thread view to native cross-section
    var threadFrames = document.querySelectorAll('.mail-view-thread-frame');
    for (var tf = 0; tf < threadFrames.length; tf++) {
      threadFrames[tf].classList.remove('ios-chat-mode-active');
      threadFrames[tf].removeAttribute('data-ios-chat-built');
      var sw = threadFrames[tf].querySelector('.ios-thread-mode-switch');
      if (sw) sw.remove();
      var st = threadFrames[tf].querySelector('.ios-chat-stage');
      if (st) st.remove();
    }

    if (document.body) {
      document.body.classList.remove('ios-login-page', 'ios-has-shell', 'ios-reading-mail');
    }

    syncVirtualListRowMetrics();
    syncThemeColor();
  }

  function applyPracticalEnhancements() {
    applyDynamicViewportScale();
    syncBodyClasses();
    tagSplitButtons();
    mountMobileTabBar();
    mountThemeToggle();
    mountMarkAllReadButton();
    enhanceSidebarAccounts();
    observeSidebarMutations();
    enhanceMobileMailReader();
    enhanceThreadChatView();
    observeMailViewMutations();
    ensureVirtualListPatched();
    syncVirtualListRowMetrics();
    enhanceMailCardsIn(document.getElementById('mail-list-scroll') || document);
    syncThemeColor();
  }

  function setPracticalTheme(enabled) {
    try {
      localStorage.setItem(PRACTICAL_THEME_KEY, enabled ? '1' : '0');
    } catch (e) {}
    applyPracticalRootAttr(enabled);

    if (enabled) {
      // If underlying native style is Express (locks dark mode & fonts) or Custom, switch underlying base to Minimal
      if (typeof window.GoferSettings !== 'undefined' && typeof window.GoferSettings.get === 'function') {
        var baseStyle = window.GoferSettings.get('theme_style') || 'classic';
        if (baseStyle === 'express' || baseStyle === 'custom') {
          suppressThemeChangeReset = true;
          try {
            window.GoferSettings.set('theme_style', 'minimal');
          } finally {
            setTimeout(function () { suppressThemeChangeReset = false; }, 120);
          }
        }
      }
      applyPracticalEnhancements();
    } else {
      teardownPracticalEnhancements();
    }

    mountPracticalThemeCard();
    syncPracticalPickerUI();
    setTimeout(syncPracticalPickerUI, 80);
  }

  // Capture-phase click & change listeners: seamlessly synchronize shadcn-templ radio-group & "实用" card
  document.addEventListener(
    'click',
    function (ev) {
      var target = ev.target;
      if (!target || !target.closest) return;
      // Ignore top-right edit/discard pencil buttons on built-in/custom cards
      if (target.closest('[data-theme-colors-edit], [data-theme-colors-discard], [data-custom-theme-edit], [data-custom-theme-delete], button')) {
        return;
      }
      var card = target.closest('[data-theme-card]');
      if (!card) return;
      var cardType = card.getAttribute('data-theme-card');
      if (cardType === 'practical') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        ev.stopPropagation();
        setPracticalTheme(true);
        return;
      }
      // Clicked Classic / Minimal / Express / a Custom theme card while in Practical mode
      if (isPracticalActive()) {
        var nativeRadio = card.querySelector('input[name="theme_style"]');
        setPracticalTheme(false);
        if (nativeRadio && !nativeRadio.hasAttribute('data-custom-theme-id') && typeof window.GoferSettings !== 'undefined' && typeof window.GoferSettings.set === 'function') {
          window.GoferSettings.set('theme_style', nativeRadio.value);
        }
        requestAnimationFrame(syncPracticalPickerUI);
        setTimeout(syncPracticalPickerUI, 80);
      } else {
        requestAnimationFrame(syncPracticalPickerUI);
      }
    },
    true
  );

  document.addEventListener(
    'change',
    function (ev) {
      var target = ev.target;
      if (!target || !target.matches || !target.matches('input[name="theme_style"]')) return;
      if (target.getAttribute('data-ios-practical-radio') === '1') {
        ev.stopImmediatePropagation();
        ev.stopPropagation();
        if (target.checked) {
          setPracticalTheme(true);
        }
        return;
      }
      // User picked Classic / Minimal / Express / a Custom theme -> exit Practical theme immediately
      if (target.checked && isPracticalActive()) {
        setPracticalTheme(false);
      } else {
        requestAnimationFrame(syncPracticalPickerUI);
      }
    },
    true
  );

  // Sync when Gofer changes theme / theme_style / custom_theme programmatically (e.g. "新建主题" saved)
  function bindGoferSettingsHooks() {
    if (window.__iosGoferSettingsHooked || !document.body) return;
    window.__iosGoferSettingsHooked = true;
    document.body.addEventListener('gofer:settings-changed', function (ev) {
      var d = ev && ev.detail;
      if (!d) return;
      if (d.key === 'theme') {
        syncThemeColor();
        syncPracticalPickerUI();
      } else if ((d.key === 'theme_style' || d.key === 'custom_theme_active') && !suppressThemeChangeReset) {
        if (isPracticalActive()) {
          setPracticalTheme(false);
        } else {
          syncPracticalPickerUI();
        }
      }
    });
    document.addEventListener('gofer:custom-themes-changed', function () {
      setTimeout(function () {
        mountPracticalThemeCard();
        syncPracticalPickerUI();
      }, 160);
    });
  }

  function init() {
    applyPracticalRootAttr(readPracticalPreference());
    bindGoferSettingsHooks();
    mountPracticalThemeCard();
    if (isPracticalActive()) {
      applyPracticalEnhancements();
    } else {
      applyDynamicViewportScale();
      syncThemeColor();
      syncPracticalPickerUI();
    }
    patchMobileBackNavigation();
    hookCardLayoutSettings();
    ensureVirtualListPatched();
  }

  var resizeRaf = 0;
  window.addEventListener('resize', function () {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      applyDynamicViewportScale();
    });
  }, { passive: true });
  window.addEventListener('orientationchange', function () {
    setTimeout(applyDynamicViewportScale, 80);
  }, { passive: true });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Coalesce back-to-back htmx:afterSwap + htmx:afterSettle into ONE rAF pass!
  var uiSyncRaf = 0;
  var uiSyncTarget = null;
  var uiSyncNeedSidebar = false;

  function scheduleUiSync(tgt, includeFull) {
    if (tgt) uiSyncTarget = tgt;
    if (
      includeFull ||
      !tgt ||
      tgt.id === 'sidebar-app-body' ||
      tgt.id === 'main-content' ||
      tgt.id === 'app-shell' ||
      (tgt.querySelector && tgt.querySelector('[data-sidebar-account]'))
    ) {
      uiSyncNeedSidebar = true;
    }
    if (uiSyncRaf) return;
    uiSyncRaf = requestAnimationFrame(function () {
      uiSyncRaf = 0;
      var target = uiSyncTarget;
      var needSidebar = uiSyncNeedSidebar;
      uiSyncTarget = null;
      uiSyncNeedSidebar = false;

      patchMobileBackNavigation();
      hookCardLayoutSettings();
      bindGoferSettingsHooks();
      mountPracticalThemeCard();
      syncThemeColor();
      if (isPracticalActive()) {
        syncBodyClasses();
        tagSplitButtons();
        mountMobileTabBar();
        mountThemeToggle();
        mountMarkAllReadButton();
        enhanceMobileMailReader();
        enhanceThreadChatView();
        observeMailViewMutations();
        if (needSidebar) {
          enhanceSidebarAccounts();
          observeSidebarMutations();
        } else {
          syncActiveAccountHighlight();
        }
        enhanceMailCardsIn(target || document.getElementById('mail-list-scroll'));
      } else {
        syncPracticalPickerUI();
      }
      ensureVirtualListPatched();
    });
  }

  document.addEventListener('htmx:afterSwap', function (ev) {
    scheduleUiSync(ev && ev.detail && ev.detail.target, false);
  });

  document.addEventListener('htmx:afterSettle', function (ev) {
    scheduleUiSync(ev && ev.detail && ev.detail.target, false);
  });

  window.addEventListener('popstate', function () {
    document.documentElement.removeAttribute('data-pane-anim');
    scheduleUiSync(document.getElementById('mail-list-scroll'), false);
  });
})();
