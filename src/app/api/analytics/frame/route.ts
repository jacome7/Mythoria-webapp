import type { NextRequest } from 'next/server';
import { getAnalyticsFrameConfig } from '@/lib/analytics/destinations';

// Keep the vendor out of the application's DOM and history, even between React effects.
// The parent supplies a private MessagePort, never its raw URL, title or referrer.
export function GET(request: NextRequest) {
  const config = getAnalyticsFrameConfig();
  const host = request.headers.get('host') || request.nextUrl.host;
  if (
    !config ||
    new URL(config.frame).host !== host ||
    request.nextUrl.search ||
    request.headers.get('sec-fetch-dest') !== 'iframe' ||
    request.headers.get('sec-fetch-site') !== 'same-site'
  ) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  const { app, frame, id } = config;
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><meta charset="utf-8">
  <meta name="referrer" content="no-referrer"><title>Mythoria</title>
  <script nonce="${nonce}">
  'use strict';
  const id = '${id}';
  window.dataLayer = [];
  function gtag(){ dataLayer.push(arguments); }
  function start(e) {
    if (location.origin !== '${frame}' || e.source !== parent || e.origin !== '${app}' ||
      e.data?.id !== id || !Number.isSafeInteger(e.data.grant) || !e.ports[0] || location.hash || location.search) return;
    removeEventListener('message', start);
    const port = e.ports[0];
    // Keep host-only vendor cookies distinct between consent lifetimes.
    const prefix = 'mythoria' + e.data.grant.toString(36);
    for (const cookie of document.cookie.split(';')) {
      const key = cookie.trim().split('=')[0];
      if (/^mythoria[a-z0-9]+_+ga(?:_|$)/.test(key) && !key.startsWith(prefix+'_'))
        document.cookie = key+'=; Max-Age=0; Path=/; SameSite=Lax';
    }
    // The parent has already verified the grant. An update here would trigger
    // an extra consent-transition hit before config is processed.
    gtag('consent','default',{analytics_storage:'granted',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
    gtag('set',{send_page_view:false,page_location:'${app}/',page_referrer:'',page_title:'Mythoria',
      cookie_domain:'none',cookie_prefix:prefix,cookie_expires:2592000,
      allow_google_signals:false,allow_ad_personalization_signals:false});
    gtag('set','ads_data_redaction',true);
    gtag('set','url_passthrough',false);
    gtag('js',new Date());
    gtag('config',id,{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false,
      cookie_domain:'none',cookie_prefix:prefix,cookie_expires:2592000,
      page_location:'${app}/',page_referrer:'',page_title:'Mythoria'});
    port.onmessage = ({data}) => {
      if (data.type === 'event') gtag('event',data.name,{...data.params,send_to:id,page_title:'Mythoria',page_referrer:''});
      if (data.type === 'get' && ['client_id','session_id'].includes(data.field)) {
        gtag('get',id,data.field,value => port.postMessage({key:data.key,value}));
      }
    };
    const script = document.createElement('script');
    script.referrerPolicy = 'no-referrer';
    script.onerror = () => port.postMessage({blocked:true});
    script.onload = () => port.postMessage({ready:true});
    script.src = 'https://www.googletagmanager.com/gtag/js?id='+id;
    document.head.append(script);
  }
  addEventListener('message', start);
  </script>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'Content-Security-Policy': `sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'nonce-${nonce}' https://www.googletagmanager.com/gtag/js; connect-src https://*.google-analytics.com/g/collect; img-src https://*.google-analytics.com/g/collect; frame-ancestors ${app}; base-uri 'none'; form-action 'none'`,
    },
  });
}
