const launcher = document.querySelector('#sms-launcher');
const openMessage = document.querySelector('#open-message');
if (launcher && openMessage) {
  const { number, draft, flow, auto } = launcher.dataset;
  const valid = /^\+[1-9]\d{6,14}$/.test(number || '') && ['phone', 'qr', 'staff'].includes(flow);
  if (valid) {
    const userAgent = navigator.userAgent || '';
    const ios = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
    const mobile = ios || /Android/.test(userAgent);
    const body = flow === 'phone' ? draft : '';
    const href = `sms:${number}${body ? `${ios ? '&' : '?'}body=${encodeURIComponent(body)}` : ''}`;
    openMessage.href = href;
    const key = `twill-sms-launch:${flow}:${location.search || ''}`;
    let attempted = false;
    const status = document.querySelector('#launch-status');
    const launch = () => {
      attempted = true;
      try { sessionStorage.setItem(key, String(Date.now())); } catch {}
      // Navigating to a native app can be blocked. Keep an explicit link and never claim it opened.
      try { location.href = href; }
      catch { if (status) status.textContent = 'Tap Open text message to try your messaging app again.'; }
    };
    openMessage.addEventListener('click', event => { event.preventDefault(); launch(); });
    let recentlyAttempted = false;
    try {
      const previous = Number(sessionStorage.getItem(key));
      recentlyAttempted = previous > 0 && Date.now() - previous >= 0 && Date.now() - previous < 300000;
    } catch {}
    // Run only on the initial visible mobile load. Returning from Messages must not launch it again.
    if (auto === 'true' && mobile && document.visibilityState === 'visible' && !recentlyAttempted && !attempted) launch();
  }
}
