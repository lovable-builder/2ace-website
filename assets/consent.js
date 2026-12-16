// Cookie consent: a banner on a visitor's first visit and a settings panel they can reopen from the footer ("Cookie settings").
//
// The choice is kept in localStorage "ace_consent" as {v, analytics, marketing, ts}. "Necessary" storage (the sign-in session, the
// language, and this choice itself) is always on and is not part of the choice. Today the site runs no analytics or marketing
// tools; when one is added it must wait for consent:
//
//   if (ACE_CONSENT.allowed('analytics')) startAnalytics();
//   ACE_CONSENT.onChange(function (c) { if (c.analytics) startAnalytics(); });
//
// Any element with data-cookie-settings (or a link to #cookie-settings) opens the panel. The text is in English, Polish and Chinese
// (the language chosen with assets/i18n.js) and is marked translate="no" so the page translator leaves it alone.
(function () {
  var KEY = 'ace_consent', VERSION = 1;
  var listeners = [];

  var T = {
    en: {
      title: 'We respect your privacy', text: 'We use storage that is needed to run the site: signing you in and remembering your language. With your permission we would also use analytics and marketing cookies. You can change your mind at any time.',
      accept: 'Accept all', reject: 'Reject all', custom: 'Customize', policy: 'Privacy policy',
      panel: 'Cookie settings', intro: 'Choose which cookies we may use. Necessary storage cannot be switched off because the site does not work without it.',
      necessary: 'Necessary', necessaryText: 'Keeps you signed in, remembers your language and remembers this choice. Always on.',
      analytics: 'Analytics', analyticsText: 'Helps us understand how the site is used so we can improve it. Not in use today.',
      marketing: 'Marketing', marketingText: 'Measures and personalises advertising. Not in use today.',
      save: 'Save my choice', on: 'On', off: 'Off', alwaysOn: 'Always on', close: 'Close'
    },
    pl: {
      title: 'Szanujemy Twoją prywatność', text: 'Używamy pamięci przeglądarki niezbędnej do działania serwisu: logowania i zapamiętania języka. Za Twoją zgodą moglibyśmy też używać plików cookie analitycznych i marketingowych. Zmianę decyzji możesz podjąć w każdej chwili.',
      accept: 'Akceptuję wszystkie', reject: 'Odrzucam wszystkie', custom: 'Dostosuj', policy: 'Polityka prywatności',
      panel: 'Ustawienia plików cookie', intro: 'Wybierz, z których plików cookie możemy korzystać. Niezbędnych nie można wyłączyć, bo serwis bez nich nie działa.',
      necessary: 'Niezbędne', necessaryText: 'Utrzymują logowanie, zapamiętują język i Twój wybór. Zawsze włączone.',
      analytics: 'Analityczne', analyticsText: 'Pomagają nam zrozumieć, jak korzystasz z serwisu, żeby go ulepszać. Obecnie nie są używane.',
      marketing: 'Marketingowe', marketingText: 'Mierzą i personalizują reklamy. Obecnie nie są używane.',
      save: 'Zapisz wybór', on: 'Włączone', off: 'Wyłączone', alwaysOn: 'Zawsze włączone', close: 'Zamknij'
    },
    zh: {
      title: '我们尊重您的隐私', text: '我们使用网站运行所必需的存储：保持登录状态和记住您的语言。经您同意，我们还可能使用分析和营销 Cookie。您可以随时更改选择。',
      accept: '全部接受', reject: '全部拒绝', custom: '自定义', policy: '隐私政策',
      panel: 'Cookie 设置', intro: '请选择我们可以使用哪些 Cookie。必要的存储无法关闭，否则网站无法正常运行。',
      necessary: '必要', necessaryText: '保持登录、记住语言和本次选择。始终开启。',
      analytics: '分析', analyticsText: '帮助我们了解网站的使用情况以便改进。目前未使用。',
      marketing: '营销', marketingText: '衡量并个性化广告。目前未使用。',
      save: '保存我的选择', on: '开', off: '关', alwaysOn: '始终开启', close: '关闭'
    },
    ar: {
      title: 'نحترم خصوصيتك', text: 'نستخدم التخزين اللازم لتشغيل الموقع: إبقاؤك مسجّل الدخول وتذكّر لغتك. وبإذنك قد نستخدم أيضًا ملفات تعريف الارتباط التحليلية والتسويقية. يمكنك تغيير رأيك في أي وقت.',
      accept: 'قبول الكل', reject: 'رفض الكل', custom: 'تخصيص', policy: 'سياسة الخصوصية',
      panel: 'إعدادات ملفات تعريف الارتباط', intro: 'اختر ملفات تعريف الارتباط التي يمكننا استخدامها. لا يمكن إيقاف التخزين الضروري لأن الموقع لا يعمل بدونه.',
      necessary: 'ضرورية', necessaryText: 'تُبقيك مسجّل الدخول، وتتذكّر لغتك وتتذكّر هذا الاختيار. مفعّلة دائمًا.',
      analytics: 'تحليلية', analyticsText: 'تساعدنا على فهم كيفية استخدام الموقع لنحسّنه. غير مستخدمة حاليًا.',
      marketing: 'تسويقية', marketingText: 'تقيس الإعلانات وتخصّصها. غير مستخدمة حاليًا.',
      save: 'حفظ اختياري', on: 'مفعّل', off: 'متوقف', alwaysOn: 'مفعّلة دائمًا', close: 'إغلاق'
    }
  };
  // Arabic only on pages that offer it (<html data-i18n-langs="ar">, see assets/i18n.js); elsewhere English.
  var OPT_IN = { ar: 1 };

  function read() {
    try {
      var c = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (c && c.v === VERSION && typeof c.analytics === 'boolean' && typeof c.marketing === 'boolean') return c;
    } catch (e) { /* no choice yet */ }
    return null;
  }
  function write(analytics, marketing) {
    var c = { v: VERSION, analytics: !!analytics, marketing: !!marketing, ts: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) { /* storage blocked: the choice lasts for this page only */ }
    memo = c;
    listeners.slice().forEach(function (f) { try { f(c); } catch (e) { /* a listener must not break the others */ } });
    try { window.dispatchEvent(new CustomEvent('ace-consent', { detail: c })); } catch (e) { /* old browser */ }
    return c;
  }
  var memo = read();

  function lang() {
    var l = null;
    try { l = localStorage.getItem('ace_lang'); } catch (e) { /* ignore */ }
    if (!l) l = (document.documentElement.lang || 'en');
    l = String(l).slice(0, 2).toLowerCase();
    if (OPT_IN[l] && ((document.documentElement.getAttribute('data-i18n-langs') || '').split(/\s+/).indexOf(l) < 0)) return 'en';
    return T[l] ? l : 'en';
  }

  window.ACE_CONSENT = {
    get: function () { return memo; },
    allowed: function (category) { return !!(memo && memo[category] === true); },
    onChange: function (f) { if (typeof f === 'function') listeners.push(f); },
    open: function () { openPanel(); }
  };

  var CSS = '#ace-cc,#ace-cc *{box-sizing:border-box}'
    + '#ace-cc{position:fixed;z-index:2147483000;left:16px;right:16px;bottom:16px;max-width:560px;background:#0B0C0E;color:#F5F4F1;border:1px solid rgba(245,244,241,.18);border-radius:8px;box-shadow:0 18px 50px rgba(0,0,0,.45);padding:20px;font:15px/1.55 "IBM Plex Sans",system-ui,sans-serif}'
    + '#ace-cc h2{font:800 18px/1.2 Archivo,"IBM Plex Sans",sans-serif;margin:0 0 8px;color:#F5F4F1}'
    + '#ace-cc p{margin:0 0 14px;color:rgba(245,244,241,.82)}#ace-cc a{color:#E39A2B}'
    + '#ace-cc .row{display:flex;flex-wrap:wrap;gap:10px;align-items:center}'
    + '#ace-cc button{font:600 14px "IBM Plex Sans",system-ui,sans-serif;min-height:44px;padding:10px 18px;border-radius:4px;cursor:pointer;border:1px solid rgba(245,244,241,.4);background:transparent;color:#F5F4F1}'
    + '#ace-cc button:hover{background:rgba(245,244,241,.1)}'
    + '#ace-cc button.pri{background:#E39A2B;border-color:#E39A2B;color:#0B0C0E}#ace-cc button.pri:hover{background:#F0AE47}'
    + '#ace-cc button:focus-visible,#ace-cc input:focus-visible,#ace-cc a:focus-visible{outline:3px solid rgba(227,154,43,.75);outline-offset:2px}'
    + '#ace-cc .opt{display:flex;gap:14px;justify-content:space-between;align-items:flex-start;padding:12px 0;border-top:1px solid rgba(245,244,241,.14)}'
    + '#ace-cc .opt b{display:block;font-size:15px;color:#F5F4F1}#ace-cc .opt span{display:block;font-size:13px;color:rgba(245,244,241,.7)}'
    + '#ace-cc .tg{flex:none;font-size:13px;color:rgba(245,244,241,.7);white-space:nowrap}'
    + '#ace-cc input[type=checkbox]{appearance:none;-webkit-appearance:none;flex:none;width:44px;height:26px;border-radius:13px;background:rgba(245,244,241,.25);position:relative;cursor:pointer;margin:0;border:0}'
    + '#ace-cc input[type=checkbox]::after{content:"";position:absolute;top:3px;left:3px;width:20px;height:20px;border-radius:50%;background:#F5F4F1;transition:transform .15s}'
    + '#ace-cc input[type=checkbox]:checked{background:#E39A2B}#ace-cc input[type=checkbox]:checked::after{transform:translateX(18px);background:#0B0C0E}'
    + '#ace-cc.panel{max-height:calc(100vh - 32px);overflow:auto}'
    + '#ace-cc-back{position:fixed;inset:0;z-index:2147482999;background:rgba(11,12,14,.55)}'
    + '@media(min-width:700px){#ace-cc{left:24px;right:auto;bottom:24px}#ace-cc.panel{left:50%;right:auto;bottom:auto;top:50%;transform:translate(-50%,-50%);width:min(560px,calc(100vw - 32px))}}'
    + '@media(prefers-reduced-motion:reduce){#ace-cc input[type=checkbox]::after{transition:none}}';

  var root = null, back = null, lastFocus = null;

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    if (html != null) e.innerHTML = html;
    return e;
  }
  function style() {
    if (document.getElementById('ace-cc-style')) return;
    var s = el('style', { id: 'ace-cc-style' }); s.textContent = CSS; document.head.appendChild(s);
  }
  function close() {
    if (root && root.parentNode) root.parentNode.removeChild(root);
    if (back && back.parentNode) back.parentNode.removeChild(back);
    root = back = null;
    document.removeEventListener('keydown', onKey, true);
    if (lastFocus && lastFocus.focus && document.contains(lastFocus)) { try { lastFocus.focus(); } catch (e) { /* ignore */ } }
    lastFocus = null;
  }
  function onKey(e) {
    if (!root) return;
    if (e.key === 'Escape' && root.classList.contains('panel') && memo) { e.preventDefault(); close(); return; }
    if (e.key === 'Tab' && root.classList.contains('panel')) {   // keep the keyboard inside the open panel
      var f = [].slice.call(root.querySelectorAll('button,input,a[href]')).filter(function (x) { return !x.disabled; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  function mount(node, modal) {
    style();
    if (root) close();
    lastFocus = document.activeElement;
    root = node; root.setAttribute('translate', 'no'); root.setAttribute('data-i18n-skip', '');
    if (modal) { back = el('div', { id: 'ace-cc-back' }); back.addEventListener('click', function () { if (memo) close(); }); document.body.appendChild(back); }
    document.body.appendChild(root);
    document.addEventListener('keydown', onKey, true);
  }

  function openBanner() {
    var t = T[lang()];
    var n = el('div', { id: 'ace-cc', role: 'dialog', 'aria-labelledby': 'ace-cc-t', 'aria-describedby': 'ace-cc-d' },
      '<h2 id="ace-cc-t"></h2><p id="ace-cc-d"></p><div class="row"><button type="button" class="pri" data-a="accept"></button><button type="button" data-a="reject"></button><button type="button" data-a="custom"></button></div>');
    n.querySelector('#ace-cc-t').textContent = t.title;
    var d = n.querySelector('#ace-cc-d'); d.textContent = t.text + ' ';
    var a = el('a', { href: '/privacy' }); a.textContent = t.policy; d.appendChild(a);
    n.querySelector('[data-a=accept]').textContent = t.accept;
    n.querySelector('[data-a=reject]').textContent = t.reject;
    n.querySelector('[data-a=custom]').textContent = t.custom;
    n.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-a]'); if (!b) return;
      var act = b.getAttribute('data-a');
      if (act === 'accept') { write(true, true); close(); }
      else if (act === 'reject') { write(false, false); close(); }
      else openPanel();
    });
    mount(n, false);
  }

  function openPanel() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', openPanel); return; }
    var t = T[lang()], c = memo || { analytics: false, marketing: false };
    var n = el('div', { id: 'ace-cc', class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ace-cc-t' },
      '<h2 id="ace-cc-t"></h2><p id="ace-cc-d"></p>'
      + '<div class="opt"><div><b data-k="necessary"></b><span data-k="necessaryText"></span></div><span class="tg" data-k="alwaysOn"></span></div>'
      + '<div class="opt"><div><b><label for="ace-cc-an" data-k="analytics"></label></b><span data-k="analyticsText"></span></div><input id="ace-cc-an" type="checkbox"></div>'
      + '<div class="opt"><div><b><label for="ace-cc-mk" data-k="marketing"></label></b><span data-k="marketingText"></span></div><input id="ace-cc-mk" type="checkbox"></div>'
      + '<div class="row" style="margin-top:14px"><button type="button" class="pri" data-a="save"></button><button type="button" data-a="accept"></button><button type="button" data-a="reject"></button></div>');
    n.querySelector('#ace-cc-t').textContent = t.panel;
    var d = n.querySelector('#ace-cc-d'); d.textContent = t.intro + ' ';
    var a = el('a', { href: '/privacy' }); a.textContent = t.policy; d.appendChild(a);
    [].forEach.call(n.querySelectorAll('[data-k]'), function (x) { x.textContent = t[x.getAttribute('data-k')]; });
    n.querySelector('[data-a=save]').textContent = t.save;
    n.querySelector('[data-a=accept]').textContent = t.accept;
    n.querySelector('[data-a=reject]').textContent = t.reject;
    var an = n.querySelector('#ace-cc-an'), mk = n.querySelector('#ace-cc-mk');
    an.checked = !!c.analytics; mk.checked = !!c.marketing;
    n.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button[data-a]'); if (!b) return;
      var act = b.getAttribute('data-a');
      if (act === 'save') write(an.checked, mk.checked);
      else if (act === 'accept') write(true, true);
      else write(false, false);
      close();
    });
    mount(n, true);
    var f = n.querySelector('[data-a=save]'); if (f) f.focus();
  }

  // The footer links. Delegated, so links added later (and pages built by script) work too.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-cookie-settings],a[href="#cookie-settings"]');
    if (!a) return;
    e.preventDefault();
    openPanel();
  });

  // Footer links carry English text for pages without script; here they take the visitor's language.
  function labelLinks() {
    var t = T[lang()].panel;
    [].forEach.call(document.querySelectorAll('[data-cc-label]'), function (a) { a.textContent = t; });
  }
  function start() { labelLinks(); if (!memo) openBanner(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
